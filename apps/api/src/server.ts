import Fastify from "fastify";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import multipart from "@fastify/multipart";
import { openDatabase } from "@orbita/db";
import { LoginSchema, RegisterSchema } from "@orbita/shared";
import { randomBytes, scrypt as scryptCallback, createHash, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { requireRoles, type UserContext } from "./auth.js";
import { registerDailyLoopRoutes } from "./routes/daily-loop.js";
import { registerKnowledgeRoutes } from "./routes/knowledge.js";
import { registerVaultRoutes } from "./routes/vault.js";
import { registerCrmRoutes } from "./routes/crm.js";
import { registerPdfRoutes } from "./routes/pdf.js";
import { registerDevStudioRoutes } from "./routes/dev-studio.js";
import { registerNotificationRoutes } from "./routes/notifications.js";
import { registerSecurityRoutes } from "./routes/security.js";
import { registerMediaRoutes } from "./routes/media.js";
import { registerDeviceRoutes } from "./routes/devices.js";

const scrypt = promisify(scryptCallback);

const sessionCookieName = "orbita_session";
const sessionTtlDays = Number.parseInt(process.env.SESSION_TTL_DAYS ?? "14", 10);
const defaultAgents = [
  { name: "Research", role: "Research", skillFiles: ["lead-audit.md", "doc-summarizer.md"] },
  { name: "Writer", role: "Writer", skillFiles: ["weekly-brag.md", "doc-summarizer.md"] },
  { name: "Support", role: "Support", skillFiles: ["reply-triage.md"] }
] as const;

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const derived = (await scrypt(password, salt, 64)) as Buffer;
  return `scrypt:${salt}:${derived.toString("hex")}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algorithm, salt, expectedHex] = stored.split(":");
  if (algorithm !== "scrypt" || !salt || !expectedHex) return false;
  const expected = Buffer.from(expectedHex, "hex");
  const actual = (await scrypt(password, salt, expected.length)) as Buffer;
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export async function buildServer() {
  if (!Number.isInteger(sessionTtlDays) || sessionTtlDays < 1 || sessionTtlDays > 365) {
    throw new Error("SESSION_TTL_DAYS must be an integer between 1 and 365.");
  }
  const sessionSecret = process.env.SESSION_SECRET ??
    (process.env.NODE_ENV === "production" ? undefined : "orbita-development-session-secret-change-me");
  if (!sessionSecret || sessionSecret.length < 32) {
    throw new Error("SESSION_SECRET must contain at least 32 characters.");
  }

  const app = Fastify({ logger: process.env.NODE_ENV !== "test" });
  const { sqlite } = await openDatabase();
  app.decorateRequest("userContext", null);
  app.addHook("onClose", async () => sqlite.close());

  await app.register(helmet);
  await app.register(cors, {
    origin: process.env.WEB_ORIGIN ?? "http://localhost:5173",
    credentials: true
  });
  await app.register(cookie, { secret: sessionSecret });
  await app.register(rateLimit, { max: 120, timeWindow: "1 minute" });
  await app.register(multipart, { limits: { fileSize: 25 * 1024 * 1024, files: 1, fields: 5 } });

  app.addHook("preHandler", async (request) => {
    const signedCookie = request.cookies[sessionCookieName];
    if (!signedCookie) return;
    const unsigned = request.unsignCookie(signedCookie);
    if (!unsigned.valid || !unsigned.value) return;
    const tokenHash = hashToken(unsigned.value);
    const row = sqlite.prepare(`
      SELECT u.id, u.email, u.display_name AS displayName,
             w.id AS workspaceId, w.name AS workspaceName, m.role
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      JOIN memberships m ON m.user_id = u.id
      JOIN workspaces w ON w.id = m.workspace_id
      WHERE s.token_hash = ? AND s.expires_at > ?
      ORDER BY m.created_at ASC LIMIT 1
    `).get(tokenHash, Date.now()) as UserContext | undefined;
    if (row) request.userContext = row;
  });

  app.get("/api/health", async () => ({ status: "ok", timestamp: new Date().toISOString() }));

  app.post("/api/auth/register", async (request, reply) => {
    const parsed = RegisterSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid registration details.", issues: parsed.error.issues });
    }
    const input = parsed.data;
    const email = input.email.trim().toLowerCase();
    const exists = sqlite.prepare("SELECT 1 FROM users WHERE email = ?").get(email);
    if (exists) return reply.code(409).send({ error: "An account with this email already exists." });

    const userId = randomBytes(16).toString("hex");
    const workspaceId = randomBytes(16).toString("hex");
    const now = Date.now();
    const passwordHash = await hashPassword(input.password);
    sqlite.transaction(() => {
      sqlite.prepare("INSERT INTO users (id, email, display_name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)")
        .run(userId, email, input.displayName.trim(), passwordHash, now);
      sqlite.prepare("INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)")
        .run(workspaceId, input.workspaceName.trim(), now);
      sqlite.prepare("INSERT INTO memberships (id, user_id, workspace_id, role, created_at) VALUES (?, ?, ?, 'Owner', ?)")
        .run(randomBytes(16).toString("hex"), userId, workspaceId, now);
      const insertAgent = sqlite.prepare(`
        INSERT INTO agents (id, workspace_id, name, role, model, allowed_tools, skill_files, enabled, created_at, updated_at)
        VALUES (?, ?, ?, ?, '', '[]', ?, 0, ?, ?)
      `);
      for (const agent of defaultAgents) {
        insertAgent.run(randomBytes(16).toString("hex"), workspaceId, agent.name, agent.role, JSON.stringify(agent.skillFiles), now, now);
      }
      const insertReply = sqlite.prepare(`
        INSERT INTO canned_replies (id, workspace_id, title, body, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      insertReply.run(randomBytes(16).toString("hex"), workspaceId, "Acknowledgement",
        "Thanks for reaching out. We have received your message and will follow up soon.", now, now);
      insertReply.run(randomBytes(16).toString("hex"), workspaceId, "Need more details",
        "Could you share a little more detail so we can investigate this for you?", now, now);
      insertReply.run(randomBytes(16).toString("hex"), workspaceId, "Resolution",
        "This issue has been resolved. Please let us know if you need anything else.", now, now);
      sqlite.prepare("INSERT INTO audit_logs (id, workspace_id, actor_id, action, entity_type, entity_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(randomBytes(16).toString("hex"), workspaceId, userId, "auth.register", "user", userId, now);
    })();
    await createSession(userId, reply, sqlite);
    return reply.code(201).send({ id: userId, email, displayName: input.displayName.trim() });
  });

  app.post("/api/auth/login", async (request, reply) => {
    const parsed = LoginSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid login details.", issues: parsed.error.issues });
    }
    const email = parsed.data.email.trim().toLowerCase();
    const user = sqlite.prepare("SELECT id, email, display_name AS displayName, password_hash AS passwordHash FROM users WHERE email = ?")
      .get(email) as { id: string; email: string; displayName: string; passwordHash: string } | undefined;
    if (!user || !(await verifyPassword(parsed.data.password, user.passwordHash))) {
      return reply.code(401).send({ error: "Email or password is incorrect." });
    }
    await createSession(user.id, reply, sqlite);
    return { id: user.id, email: user.email, displayName: user.displayName };
  });

  app.get("/api/auth/me", async (request, reply) => {
    if (!request.userContext) return reply.code(401).send({ error: "Authentication required." });
    const { id, email, displayName, workspaceId, workspaceName, role } = request.userContext;
    return { id, email, displayName, workspaceId, workspaceName, role };
  });

  app.post("/api/auth/logout", async (request, reply) => {
    const signedCookie = request.cookies[sessionCookieName];
    if (signedCookie) {
      const unsigned = request.unsignCookie(signedCookie);
      if (unsigned.valid && unsigned.value) {
        sqlite.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(unsigned.value));
      }
    }
    reply.clearCookie(sessionCookieName, { path: "/" });
    return reply.code(204).send();
  });

  await registerDailyLoopRoutes(app, sqlite);
  await registerCrmRoutes(app, sqlite);
  await registerKnowledgeRoutes(app, sqlite);
  await registerVaultRoutes(app, sqlite);
  await registerPdfRoutes(app, sqlite);
  await registerDevStudioRoutes(app, sqlite);
  await registerNotificationRoutes(app, sqlite);
  await registerSecurityRoutes(app, sqlite);
  await registerMediaRoutes(app, sqlite);
  await registerDeviceRoutes(app, sqlite);
  return app;
}

async function createSession(userId: string, reply: import("fastify").FastifyReply, sqlite: Awaited<ReturnType<typeof openDatabase>>["sqlite"]) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = Date.now() + sessionTtlDays * 24 * 60 * 60 * 1000;
  sqlite.prepare("INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)")
    .run(hashToken(token), userId, expiresAt, Date.now());
  sqlite.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(Date.now());
  reply.setCookie(sessionCookieName, token, {
    signed: true,
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: sessionTtlDays * 24 * 60 * 60
  });
}
