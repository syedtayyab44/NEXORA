import type { FastifyInstance } from "fastify";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { NotificationAppSchema, NotificationSchema, NotificationWebhookSchema } from "@orbita/shared";
import type { openDatabase } from "@orbita/db";
import { requireRoles, type UserContext } from "../auth.js";
import { assertSafeOutboundUrl, safeHttpRequest } from "../services/phase4.js";
import { requestPhase4Deletion } from "../services/phase4-approval.js";

type Sqlite = Awaited<ReturnType<typeof openDatabase>>["sqlite"];
const readAccess = requireRoles(["Owner", "Member", "Client"]);
const writeAccess = requireRoles(["Owner", "Member"]);
const id = () => randomBytes(16).toString("hex");
const hash = (token: string) => createHash("sha256").update(token).digest();

function audit(sqlite: Sqlite, user: UserContext, action: string, type: string, entityId: string) {
  sqlite.prepare(`INSERT INTO audit_logs (id, workspace_id, actor_id, action, entity_type, entity_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id(), user.workspaceId, user.id, action, type, entityId, Date.now());
}

export async function registerNotificationRoutes(app: FastifyInstance, sqlite: Sqlite) {
  app.get("/api/notification-apps", { preHandler: readAccess }, async (request) => {
    const apps = sqlite.prepare(`SELECT id, name, webhook_url AS webhookUrl, webhook_enabled AS webhookEnabled,
      created_at AS createdAt, updated_at AS updatedAt FROM notification_apps WHERE workspace_id = ? ORDER BY created_at DESC`)
      .all(request.userContext!.workspaceId) as Array<{
        id: string; name: string; webhookUrl: string; webhookEnabled: number; createdAt: number; updatedAt: number;
      }>;
    return apps.map(({ webhookUrl, ...item }) => ({
      ...item, webhookEndpoint: webhookUrl ? new URL(webhookUrl).origin : ""
    }));
  });

  app.post("/api/notification-apps", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = NotificationAppSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid notification app.", issues: parsed.error.issues });
    const user = request.userContext!;
    const appId = id();
    const token = randomBytes(32).toString("base64url");
    const now = Date.now();
    sqlite.prepare(`INSERT INTO notification_apps (id, workspace_id, name, token_hash, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(appId, user.workspaceId, parsed.data.name, hash(token).toString("hex"), now, now);
    audit(sqlite, user, "notification.app.create", "notification_app", appId);
    return reply.code(201).send({ id: appId, name: parsed.data.name, token, createdAt: now });
  });

  app.patch("/api/notification-apps/:id", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = NotificationAppSchema.partial().safeParse(request.body);
    if (!parsed.success || !parsed.data.name) return reply.code(400).send({ error: "Provide a valid app name." });
    const user = request.userContext!;
    const appId = (request.params as { id: string }).id;
    if (!sqlite.prepare("SELECT 1 FROM notification_apps WHERE id = ? AND workspace_id = ?").get(appId, user.workspaceId)) {
      return reply.code(404).send({ error: "Notification app not found." });
    }
    sqlite.prepare("UPDATE notification_apps SET name = ?, updated_at = ? WHERE id = ? AND workspace_id = ?")
      .run(parsed.data.name, Date.now(), appId, user.workspaceId);
    audit(sqlite, user, "notification.app.update", "notification_app", appId);
    return { id: appId, name: parsed.data.name };
  });

  app.post("/api/notification-apps/:id/rotate-token", { preHandler: writeAccess }, async (request, reply) => {
    const user = request.userContext!;
    const appId = (request.params as { id: string }).id;
    if (!sqlite.prepare("SELECT 1 FROM notification_apps WHERE id = ? AND workspace_id = ?").get(appId, user.workspaceId)) {
      return reply.code(404).send({ error: "Notification app not found." });
    }
    const token = randomBytes(32).toString("base64url");
    sqlite.prepare("UPDATE notification_apps SET token_hash = ?, updated_at = ? WHERE id = ? AND workspace_id = ?")
      .run(hash(token).toString("hex"), Date.now(), appId, user.workspaceId);
    audit(sqlite, user, "notification.app.rotate", "notification_app", appId);
    return { id: appId, token };
  });

  app.delete("/api/notification-apps/:id", { preHandler: writeAccess }, async (request, reply) => {
    const user = request.userContext!;
    const appId = (request.params as { id: string }).id;
    const queued = requestPhase4Deletion(sqlite, user, "notification-app", appId);
    if (!queued) return reply.code(404).send({ error: "Notification app not found." });
    return reply.code(202).send(queued);
  });

  app.post("/api/notification-apps/:id/webhook-request", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = NotificationWebhookSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid webhook URL.", issues: parsed.error.issues });
    const user = request.userContext!;
    const appId = (request.params as { id: string }).id;
    const notificationApp = sqlite.prepare("SELECT name FROM notification_apps WHERE id = ? AND workspace_id = ?")
      .get(appId, user.workspaceId) as { name: string } | undefined;
    if (!notificationApp) return reply.code(404).send({ error: "Notification app not found." });
    const webhook = new URL(parsed.data.url);
    if ([...webhook.searchParams.keys()].some((key) => /token|secret|password|api[-_]?key|auth|credential/i.test(key))) {
      return reply.code(400).send({ error: "Webhook URLs cannot contain credential-like query parameters." });
    }
    try {
      await assertSafeOutboundUrl(parsed.data.url, false, true);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Webhook destination is not allowed." });
    }
    const approvalId = id();
    const now = Date.now();
    const payload = JSON.stringify({ action: "notification_webhook", appId, webhookUrl: parsed.data.url });
    sqlite.prepare(`INSERT INTO approvals (id, workspace_id, type, title, description, payload, status, requested_by, created_at)
      VALUES (?, ?, 'scheduled_action', ?, ?, ?, 'pending', ?, ?)`)
      .run(approvalId, user.workspaceId, `Enable webhook for ${notificationApp.name}`,
        "Review and approve this HTTPS notification forwarding destination.", payload, user.id, now);
    audit(sqlite, user, "notification.webhook.request", "approval", approvalId);
    return reply.code(201).send({ approvalId });
  });

  app.get("/api/notifications", { preHandler: readAccess }, async (request) => {
    return sqlite.prepare(`SELECT n.id, n.app_id AS appId, a.name AS appName, n.title, n.message, n.priority, n.created_at AS createdAt,
      d.status AS deliveryStatus, d.status_code AS statusCode, d.error AS deliveryError
      FROM notifications n JOIN notification_apps a ON a.id = n.app_id
      LEFT JOIN notification_deliveries d ON d.notification_id = n.id
      WHERE n.workspace_id = ? ORDER BY n.created_at DESC LIMIT 200`).all(request.userContext!.workspaceId);
  });

  app.post("/api/notify", async (request, reply) => {
    const parsed = NotificationSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid notification.", issues: parsed.error.issues });
    const authorization = request.headers.authorization ?? "";
    const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    if (!token || token.length > 200) return reply.code(401).send({ error: "A notification app bearer token is required." });
    const digest = hash(token);
    const apps = sqlite.prepare("SELECT id, workspace_id AS workspaceId, token_hash AS tokenHash, webhook_url AS webhookUrl, webhook_enabled AS webhookEnabled FROM notification_apps")
      .all() as Array<{ id: string; workspaceId: string; tokenHash: string; webhookUrl: string; webhookEnabled: number }>;
    const appRecord = apps.find((item) => timingSafeEqual(digest, Buffer.from(item.tokenHash, "hex")));
    if (!appRecord) return reply.code(401).send({ error: "Notification token is invalid." });
    const notificationId = id();
    const now = Date.now();
    sqlite.prepare("INSERT INTO notifications (id, workspace_id, app_id, title, message, priority, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(notificationId, appRecord.workspaceId, appRecord.id, parsed.data.title, parsed.data.message, parsed.data.priority, now);

    if (!appRecord.webhookEnabled || !appRecord.webhookUrl) {
      sqlite.prepare(`INSERT INTO notification_deliveries (id, workspace_id, notification_id, status, created_at)
        VALUES (?, ?, ?, 'stored', ?)`).run(id(), appRecord.workspaceId, notificationId, now);
      return reply.code(202).send({ id: notificationId, status: "stored" });
    }
    const started = Date.now();
    try {
      const result = await safeHttpRequest(appRecord.webhookUrl, {
        method: "POST",
        requireHttps: true,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: parsed.data.title, message: parsed.data.message, priority: parsed.data.priority }),
        maxResponseBytes: 16 * 1024,
        timeoutMs: 5000
      });
      const status = result.statusCode >= 200 && result.statusCode < 300 ? "forwarded" : "failed";
      sqlite.prepare(`INSERT INTO notification_deliveries (id, workspace_id, notification_id, status, status_code, latency_ms, error, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id(), appRecord.workspaceId, notificationId, status, result.statusCode,
        Date.now() - started, status === "failed" ? "Webhook returned a non-success status." : "", now);
      return reply.code(202).send({ id: notificationId, status });
    } catch {
      sqlite.prepare(`INSERT INTO notification_deliveries (id, workspace_id, notification_id, status, latency_ms, error, created_at)
        VALUES (?, ?, ?, 'failed', ?, 'Webhook forwarding was blocked or failed.', ?)`)
        .run(id(), appRecord.workspaceId, notificationId, Date.now() - started, now);
      return reply.code(202).send({ id: notificationId, status: "stored", webhook: "failed" });
    }
  });
}

export async function executeNotificationWebhookApproval(sqlite: Sqlite, user: UserContext, payload: Record<string, unknown>) {
  if (payload.action !== "notification_webhook" || typeof payload.appId !== "string" || typeof payload.webhookUrl !== "string") {
    return false;
  }
  await assertSafeOutboundUrl(payload.webhookUrl, false, true);
  const found = sqlite.prepare("SELECT 1 FROM notification_apps WHERE id = ? AND workspace_id = ?")
    .get(payload.appId, user.workspaceId);
  if (!found) throw new Error("Notification app no longer exists in this workspace.");
  sqlite.prepare("UPDATE notification_apps SET webhook_url = ?, webhook_enabled = 1, updated_at = ? WHERE id = ? AND workspace_id = ?")
    .run(payload.webhookUrl, Date.now(), payload.appId, user.workspaceId);
  sqlite.prepare(`INSERT INTO audit_logs (id, workspace_id, actor_id, action, entity_type, entity_id, created_at)
    VALUES (?, ?, ?, 'notification.webhook.approve', 'notification_app', ?, ?)`)
    .run(id(), user.workspaceId, user.id, payload.appId, Date.now());
  return true;
}
