import type { FastifyInstance } from "fastify";
import { randomBytes, createCipheriv, createDecipheriv, createHash } from "node:crypto";
import { cpus, freemem, loadavg, totalmem, uptime } from "node:os";
import { statfs } from "node:fs/promises";
import {
  ApiCollectionSchema, ApiEnvironmentSchema, ApiRequestRunSchema, ApiRequestSchema,
  ApiVariableSchema, CodeSnippetSchema, MonitoredEndpointSchema
} from "@orbita/shared";
import type { openDatabase } from "@orbita/db";
import { requireRoles, type UserContext } from "../auth.js";
import { safeHttpRequest } from "../services/phase4.js";
import { requestPhase4Deletion } from "../services/phase4-approval.js";
import { databasePathFromUrl } from "@orbita/db";
import { dirname } from "node:path";

type Sqlite = Awaited<ReturnType<typeof openDatabase>>["sqlite"];
const readAccess = requireRoles(["Owner", "Member"]);
const writeAccess = requireRoles(["Owner", "Member"]);
const id = () => randomBytes(16).toString("hex");

function audit(sqlite: Sqlite, user: UserContext, action: string, type: string, entityId: string) {
  sqlite.prepare(`INSERT INTO audit_logs (id, workspace_id, actor_id, action, entity_type, entity_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id(), user.workspaceId, user.id, action, type, entityId, Date.now());
}

function secretKey() {
  return createHash("sha256").update(process.env.SESSION_SECRET ?? "orbita-development-session-secret-change-me").digest();
}

function encryptSecret(value: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secretKey(), iv);
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return `enc1:${iv.toString("base64url")}:${cipher.getAuthTag().toString("base64url")}:${data.toString("base64url")}`;
}

function decryptSecret(value: string) {
  const [version, iv, tag, body] = value.split(":");
  if (version !== "enc1" || !iv || !tag || body === undefined) throw new Error("Stored secret has an unsupported format.");
  const decipher = createDecipheriv("aes-256-gcm", secretKey(), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
}

type Variables = Map<string, { value: string; secret: boolean }>;
type SqlParameter = string | number | null | Uint8Array;

function sqlParameter(value: unknown): SqlParameter {
  if (value === null || typeof value === "string" || typeof value === "number" || value instanceof Uint8Array) return value;
  throw new Error("Invalid database update value.");
}

function loadVariables(sqlite: Sqlite, workspaceId: string, environmentId: string | null): Variables {
  const values = new Map<string, { value: string; secret: boolean }>();
  if (!environmentId) return values;
  const rows = sqlite.prepare(`SELECT name, value, is_secret AS secret FROM api_environment_variables
    WHERE workspace_id = ? AND environment_id = ?`).all(workspaceId, environmentId);
  for (const row of rows) {
    const secret = Boolean(row.secret);
    values.set(String(row.name), {
      value: secret ? decryptSecret(String(row.value)) : String(row.value),
      secret
    });
  }
  return values;
}

function interpolate(value: string, variables: Variables) {
  return value.replace(/\{\{([A-Za-z_][A-Za-z0-9_]*)\}\}/g, (_match, name: string) => {
    const variable = variables.get(name);
    if (!variable) throw new Error(`Environment variable "${name}" is not defined.`);
    return variable.value;
  });
}

function redactedText(value: string, variables: Variables) {
  let result = value;
  for (const { value: secret, secret: isSecret } of variables.values()) {
    if (isSecret && secret.length > 2) result = result.replaceAll(secret, "[redacted]");
  }
  return result;
}

function safeUrlForDisplay(raw: string) {
  const url = new URL(raw);
  for (const key of [...url.searchParams.keys()]) {
    if (/(?:token|secret|password|key|auth|credential)/i.test(key)) url.searchParams.set(key, "[redacted]");
  }
  return url.toString();
}

function redactedHeaders(headers: Record<string, string>) {
  return Object.fromEntries(Object.entries(headers).map(([name, value]) => [
    name,
    /authorization|cookie|token|secret|password|api[-_]?key/i.test(name) ? "[redacted]" : value
  ]));
}

function providerList() {
  const providers = [
    { id: "ollama", name: "Ollama", url: process.env.OLLAMA_BASE_URL ?? "", configured: Boolean(process.env.OLLAMA_BASE_URL), key: "" },
    { id: "openai", name: "OpenAI-compatible", url: process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1", configured: Boolean(process.env.OPENAI_API_KEY), key: process.env.OPENAI_API_KEY ?? "" },
    { id: "anthropic", name: "Anthropic", url: "https://api.anthropic.com/v1/models", configured: Boolean(process.env.ANTHROPIC_API_KEY), key: process.env.ANTHROPIC_API_KEY ?? "" },
    { id: "gemini", name: "Gemini", url: "https://generativelanguage.googleapis.com/v1beta/models", configured: Boolean(process.env.GEMINI_API_KEY), key: process.env.GEMINI_API_KEY ?? "" }
  ];
  return providers;
}

function providerEndpoint(url: string) {
  if (!url) return "";
  const parsed = new URL(url);
  return `${parsed.protocol}//${parsed.hostname}${parsed.port ? `:${parsed.port}` : ""}`;
}

function parseCurl(input: string) {
  if (input.length > 10000) throw new Error("cURL input exceeds the 10 KB limit.");
  const tokens: string[] = [];
  let token = "";
  let quote: "'" | '"' | null = null;
  for (let index = 0; index < input.length; index += 1) {
    const character = input[index]!;
    if (quote === "'") {
      if (character === "'") quote = null;
      else token += character;
    } else if (quote === '"') {
      if (character === '"') quote = null;
      else if (character === "\\" && index + 1 < input.length) token += input[++index]!;
      else token += character;
    } else if (character === "'" || character === '"') {
      quote = character;
    } else if (character === "\\" && index + 1 < input.length) {
      token += input[++index]!;
    } else if (/\s/.test(character)) {
      if (token) tokens.push(token), token = "";
    } else {
      token += character;
    }
  }
  if (quote) throw new Error("cURL command contains an unclosed quote.");
  if (token) tokens.push(token);
  if (tokens.shift() !== "curl") throw new Error("Paste a cURL command beginning with curl.");
  let method = "GET";
  let url = "";
  let body = "";
  const headers: Record<string, string> = {};
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (token === "-X" || token === "--request") {
      method = (tokens[++index] ?? "").toUpperCase();
    } else if (token === "-H" || token === "--header") {
      const header = tokens[++index] ?? "";
      const separator = header.indexOf(":");
      if (separator <= 0) throw new Error("cURL headers must use the Name: value format.");
      headers[header.slice(0, separator).trim()] = header.slice(separator + 1).trim();
    } else if (["-d", "--data", "--data-raw", "--data-binary"].includes(token)) {
      body = tokens[++index] ?? "";
      if (method === "GET") method = "POST";
    } else if (token === "--url") {
      url = tokens[++index] ?? "";
    } else if (token.startsWith("-")) {
      throw new Error(`Unsupported cURL option: ${token}`);
    } else {
      url = token;
    }
  }
  if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method)) throw new Error("Only GET, POST, PUT, PATCH, and DELETE can be imported.");
  if (!url) throw new Error("cURL command is missing a URL.");
  return ApiRequestRunSchema.parse({ method, url, headers, params: {}, body, environmentId: null, allowLocalTarget: false });
}

function curlQuote(value: string) {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export async function registerDevStudioRoutes(app: FastifyInstance, sqlite: Sqlite) {
  app.get("/api/dev-studio/collections", { preHandler: readAccess }, async (request) => {
    return sqlite.prepare("SELECT id, name, description, created_at AS createdAt, updated_at AS updatedAt FROM api_collections WHERE workspace_id = ? ORDER BY updated_at DESC")
      .all(request.userContext!.workspaceId);
  });

  app.post("/api/dev-studio/collections", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = ApiCollectionSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid API collection.", issues: parsed.error.issues });
    const user = request.userContext!;
    const now = Date.now();
    const collectionId = id();
    sqlite.prepare("INSERT INTO api_collections (id, workspace_id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(collectionId, user.workspaceId, parsed.data.name, parsed.data.description, now, now);
    audit(sqlite, user, "dev.collection.create", "api_collection", collectionId);
    return reply.code(201).send({ id: collectionId, ...parsed.data, createdAt: now, updatedAt: now });
  });

  app.patch("/api/dev-studio/collections/:id", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = ApiCollectionSchema.partial().safeParse(request.body);
    if (!parsed.success || !Object.keys(parsed.data ?? {}).length) return reply.code(400).send({ error: "Invalid API collection update." });
    const user = request.userContext!;
    const params = request.params as { id: string };
    const current = sqlite.prepare("SELECT id FROM api_collections WHERE id = ? AND workspace_id = ?").get(params.id, user.workspaceId);
    if (!current) return reply.code(404).send({ error: "API collection not found." });
    const fields = Object.entries(parsed.data);
    sqlite.prepare(`UPDATE api_collections SET ${fields.map(([key]) => `${key} = ?`).join(", ")}, updated_at = ? WHERE id = ? AND workspace_id = ?`)
      .run(...fields.map(([, value]) => value), Date.now(), params.id, user.workspaceId);
    audit(sqlite, user, "dev.collection.update", "api_collection", params.id);
    return { id: params.id, ...parsed.data };
  });

  app.delete("/api/dev-studio/collections/:id", { preHandler: writeAccess }, async (request, reply) => {
    const user = request.userContext!;
    const queued = requestPhase4Deletion(sqlite, user, "api-collection", (request.params as { id: string }).id);
    if (!queued) return reply.code(404).send({ error: "API collection not found." });
    return reply.code(202).send(queued);
  });

  app.get("/api/dev-studio/environments", { preHandler: readAccess }, async (request) => {
    const workspaceId = request.userContext!.workspaceId;
    return sqlite.prepare(`SELECT e.id, e.name, e.created_at AS createdAt, e.updated_at AS updatedAt,
      (SELECT COUNT(*) FROM api_environment_variables v WHERE v.environment_id = e.id) AS variableCount
      FROM api_environments e WHERE e.workspace_id = ? ORDER BY e.name`).all(workspaceId);
  });

  app.post("/api/dev-studio/environments", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = ApiEnvironmentSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid environment.", issues: parsed.error.issues });
    const user = request.userContext!;
    const now = Date.now();
    const environmentId = id();
    try {
      sqlite.prepare("INSERT INTO api_environments (id, workspace_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
        .run(environmentId, user.workspaceId, parsed.data.name, now, now);
    } catch (error) {
      if (error instanceof Error && error.message.includes("UNIQUE constraint failed")) {
        return reply.code(409).send({ error: "An environment with this name already exists." });
      }
      throw error;
    }
    audit(sqlite, user, "dev.environment.create", "api_environment", environmentId);
    return reply.code(201).send({ id: environmentId, ...parsed.data, createdAt: now, updatedAt: now });
  });

  app.patch("/api/dev-studio/environments/:id", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = ApiEnvironmentSchema.partial().safeParse(request.body);
    if (!parsed.success || !parsed.data.name) return reply.code(400).send({ error: "Invalid environment update." });
    const user = request.userContext!;
    const envId = (request.params as { id: string }).id;
    if (!sqlite.prepare("SELECT 1 FROM api_environments WHERE id = ? AND workspace_id = ?").get(envId, user.workspaceId)) {
      return reply.code(404).send({ error: "Environment not found." });
    }
    try {
      sqlite.prepare("UPDATE api_environments SET name = ?, updated_at = ? WHERE id = ? AND workspace_id = ?")
        .run(parsed.data.name, Date.now(), envId, user.workspaceId);
    } catch (error) {
      if (error instanceof Error && error.message.includes("UNIQUE constraint failed")) {
        return reply.code(409).send({ error: "An environment with this name already exists." });
      }
      throw error;
    }
    audit(sqlite, user, "dev.environment.update", "api_environment", envId);
    return { id: envId, ...parsed.data };
  });

  app.delete("/api/dev-studio/environments/:id", { preHandler: writeAccess }, async (request, reply) => {
    const user = request.userContext!;
    const envId = (request.params as { id: string }).id;
    const queued = requestPhase4Deletion(sqlite, user, "api-environment", envId);
    if (!queued) return reply.code(404).send({ error: "Environment not found." });
    return reply.code(202).send(queued);
  });

  app.get("/api/dev-studio/environments/:id/variables", { preHandler: readAccess }, async (request, reply) => {
    const user = request.userContext!;
    const envId = (request.params as { id: string }).id;
    if (!sqlite.prepare("SELECT 1 FROM api_environments WHERE id = ? AND workspace_id = ?").get(envId, user.workspaceId)) {
      return reply.code(404).send({ error: "Environment not found." });
    }
    return sqlite.prepare(`SELECT id, name, CASE WHEN is_secret = 1 THEN '' ELSE value END AS value,
      is_secret AS secret, CASE WHEN value = '' THEN 0 ELSE 1 END AS hasValue, updated_at AS updatedAt
      FROM api_environment_variables WHERE environment_id = ? AND workspace_id = ? ORDER BY name`).all(envId, user.workspaceId);
  });

  app.put("/api/dev-studio/environments/:id/variables", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = ApiVariableSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid environment variable.", issues: parsed.error.issues });
    const user = request.userContext!;
    const envId = (request.params as { id: string }).id;
    if (!sqlite.prepare("SELECT 1 FROM api_environments WHERE id = ? AND workspace_id = ?").get(envId, user.workspaceId)) {
      return reply.code(404).send({ error: "Environment not found." });
    }
    const value = parsed.data.secret ? encryptSecret(parsed.data.value) : parsed.data.value;
    const now = Date.now();
    const existing = sqlite.prepare("SELECT id FROM api_environment_variables WHERE environment_id = ? AND name = ?")
      .get(envId, parsed.data.name);
    try {
      if (existing) {
        sqlite.prepare("UPDATE api_environment_variables SET value = ?, is_secret = ?, updated_at = ? WHERE environment_id = ? AND name = ?")
          .run(value, parsed.data.secret ? 1 : 0, now, envId, parsed.data.name);
      } else {
        sqlite.prepare(`INSERT INTO api_environment_variables (id, workspace_id, environment_id, name, value, is_secret, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id(), user.workspaceId, envId, parsed.data.name, value, parsed.data.secret ? 1 : 0, now, now);
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes("UNIQUE constraint failed")) {
        return reply.code(409).send({ error: "This variable already exists; retry the update." });
      }
      throw error;
    }
    audit(sqlite, user, "dev.environment.variable.save", "api_environment", envId);
    return reply.code(200).send({ name: parsed.data.name, secret: parsed.data.secret, hasValue: Boolean(parsed.data.value) });
  });

  app.delete("/api/dev-studio/environments/:id/variables/:name", { preHandler: writeAccess }, async (request, reply) => {
    const user = request.userContext!;
    const params = request.params as { id: string; name: string };
    const variable = sqlite.prepare("SELECT id FROM api_environment_variables WHERE environment_id = ? AND name = ? AND workspace_id = ?")
      .get(params.id, params.name, user.workspaceId) as { id: string } | undefined;
    if (!variable) return reply.code(404).send({ error: "Environment variable not found." });
    const queued = requestPhase4Deletion(sqlite, user, "environment-variable", variable.id);
    if (!queued) return reply.code(404).send({ error: "Environment variable not found." });
    return reply.code(202).send(queued);
  });

  app.get("/api/dev-studio/requests", { preHandler: readAccess }, async (request) => {
    const workspaceId = request.userContext!.workspaceId;
    return sqlite.prepare(`SELECT id, collection_id AS collectionId, environment_id AS environmentId, name, method, url,
      headers_json AS headers, params_json AS params, body, created_at AS createdAt, updated_at AS updatedAt
      FROM api_saved_requests WHERE workspace_id = ? ORDER BY updated_at DESC`).all(workspaceId).map((row) => ({
      ...row, headers: JSON.parse(String(row.headers)), params: JSON.parse(String(row.params))
    }));
  });

  app.post("/api/dev-studio/requests", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = ApiRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid saved request.", issues: parsed.error.issues });
    const user = request.userContext!;
    const input = parsed.data;
    if (input.collectionId && !sqlite.prepare("SELECT 1 FROM api_collections WHERE id = ? AND workspace_id = ?").get(input.collectionId, user.workspaceId)) {
      return reply.code(400).send({ error: "Collection does not belong to this workspace." });
    }
    if (input.environmentId && !sqlite.prepare("SELECT 1 FROM api_environments WHERE id = ? AND workspace_id = ?").get(input.environmentId, user.workspaceId)) {
      return reply.code(400).send({ error: "Environment does not belong to this workspace." });
    }
    const now = Date.now();
    const requestId = id();
    sqlite.prepare(`INSERT INTO api_saved_requests
      (id, workspace_id, collection_id, environment_id, name, method, url, headers_json, params_json, body, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(requestId, user.workspaceId, input.collectionId, input.environmentId,
      input.name, input.method, input.url, JSON.stringify(input.headers), JSON.stringify(input.params), input.body, now, now);
    audit(sqlite, user, "dev.request.create", "api_request", requestId);
    return reply.code(201).send({ id: requestId, ...input, createdAt: now, updatedAt: now });
  });

  app.patch("/api/dev-studio/requests/:id", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = ApiRequestSchema.partial().safeParse(request.body);
    if (!parsed.success || !Object.keys(parsed.data ?? {}).length) return reply.code(400).send({ error: "Invalid saved request update." });
    const user = request.userContext!;
    const requestId = (request.params as { id: string }).id;
    const current = sqlite.prepare("SELECT id FROM api_saved_requests WHERE id = ? AND workspace_id = ?").get(requestId, user.workspaceId);
    if (!current) return reply.code(404).send({ error: "Saved request not found." });
    const mapped: Record<string, unknown> = { ...parsed.data };
    if ("collectionId" in mapped) mapped.collection_id = mapped.collectionId, delete mapped.collectionId;
    if ("environmentId" in mapped) mapped.environment_id = mapped.environmentId, delete mapped.environmentId;
    if (typeof mapped.collection_id === "string" &&
        !sqlite.prepare("SELECT 1 FROM api_collections WHERE id = ? AND workspace_id = ?").get(mapped.collection_id, user.workspaceId)) {
      return reply.code(400).send({ error: "Collection does not belong to this workspace." });
    }
    if (typeof mapped.environment_id === "string" &&
        !sqlite.prepare("SELECT 1 FROM api_environments WHERE id = ? AND workspace_id = ?").get(mapped.environment_id, user.workspaceId)) {
      return reply.code(400).send({ error: "Environment does not belong to this workspace." });
    }
    if ("headers" in mapped) mapped.headers_json = JSON.stringify(mapped.headers), delete mapped.headers;
    if ("params" in mapped) mapped.params_json = JSON.stringify(mapped.params), delete mapped.params;
    const fields = Object.entries(mapped);
    sqlite.prepare(`UPDATE api_saved_requests SET ${fields.map(([key]) => `${key} = ?`).join(", ")}, updated_at = ? WHERE id = ? AND workspace_id = ?`)
      .run(...fields.map(([, value]) => sqlParameter(value ?? null)), Date.now(), requestId, user.workspaceId);
    audit(sqlite, user, "dev.request.update", "api_request", requestId);
    return { id: requestId };
  });

  app.delete("/api/dev-studio/requests/:id", { preHandler: writeAccess }, async (request, reply) => {
    const user = request.userContext!;
    const requestId = (request.params as { id: string }).id;
    const queued = requestPhase4Deletion(sqlite, user, "api-request", requestId);
    if (!queued) return reply.code(404).send({ error: "Saved request not found." });
    return reply.code(202).send(queued);
  });

  app.post("/api/dev-studio/curl/import", { preHandler: writeAccess }, async (request, reply) => {
    const body = request.body as { command?: unknown } | null;
    if (typeof body?.command !== "string") return reply.code(400).send({ error: "Provide a cURL command." });
    try {
      const parsed = parseCurl(body.command);
      return { ...parsed, name: "Imported cURL request" };
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not import cURL command." });
    }
  });

  app.post("/api/dev-studio/curl/export", { preHandler: readAccess }, async (request, reply) => {
    const parsed = ApiRequestRunSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid request to export.", issues: parsed.error.issues });
    const input = parsed.data;
    let url: URL;
    try {
      url = new URL(input.url);
    } catch {
      return reply.code(400).send({ error: "cURL export requires a concrete URL; resolve URL variables first." });
    }
    for (const [key, value] of Object.entries(input.params)) url.searchParams.set(key, value);
    const command = ["curl", "-X", curlQuote(input.method), curlQuote(url.toString()),
      ...Object.entries(input.headers).flatMap(([key, value]) => ["-H", curlQuote(`${key}: ${value}`)]),
      ...(input.body ? ["--data-raw", curlQuote(input.body)] : [])].join(" ");
    return { command };
  });

  app.post("/api/dev-studio/run", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = ApiRequestRunSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid HTTP request.", issues: parsed.error.issues });
    const user = request.userContext!;
    let variables: Variables;
    try {
      if (parsed.data.environmentId && !sqlite.prepare("SELECT 1 FROM api_environments WHERE id = ? AND workspace_id = ?")
        .get(parsed.data.environmentId, user.workspaceId)) {
        return reply.code(404).send({ error: "Environment not found." });
      }
      variables = loadVariables(sqlite, user.workspaceId, parsed.data.environmentId);
      let urlText = interpolate(parsed.data.url, variables);
      const url = new URL(urlText);
      for (const [key, value] of Object.entries(parsed.data.params)) url.searchParams.set(interpolate(key, variables), interpolate(value, variables));
      urlText = url.toString();
      const headers = Object.fromEntries(Object.entries(parsed.data.headers).map(([key, value]) => [interpolate(key, variables), interpolate(value, variables)]));
      const response = await safeHttpRequest(urlText, {
        method: parsed.data.method, headers, body: interpolate(parsed.data.body, variables),
        allowLocal: parsed.data.allowLocalTarget, maxResponseBytes: 256 * 1024, timeoutMs: 10000
      });
      return {
        status: response.statusCode,
        timingMs: response.elapsedMs,
        url: safeUrlForDisplay(response.finalUrl),
        request: { method: parsed.data.method, headers: redactedHeaders(headers) },
        response: {
          headers: Object.fromEntries(Object.entries(response.headers).map(([name, value]) => [name, redactedText(value, variables)])),
          body: redactedText(response.body, variables)
        }
      };
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "HTTP request could not be completed." });
    }
  });

  app.get("/api/dev-studio/snippets", { preHandler: readAccess }, async (request) => {
    const user = request.userContext!;
    const query = String((request.query as { q?: string }).q ?? "").slice(0, 100);
    const like = `%${query}%`;
    return sqlite.prepare(`SELECT id, title, language, code, tags_json AS tags, created_at AS createdAt, updated_at AS updatedAt
      FROM code_snippets WHERE workspace_id = ? AND (title LIKE ? OR language LIKE ? OR code LIKE ? OR tags_json LIKE ?)
      ORDER BY updated_at DESC LIMIT 200`).all(user.workspaceId, like, like, like, like).map((row) => ({
      ...row, tags: JSON.parse(String(row.tags))
    }));
  });

  app.post("/api/dev-studio/snippets", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = CodeSnippetSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid code snippet.", issues: parsed.error.issues });
    const user = request.userContext!;
    const now = Date.now();
    const snippetId = id();
    sqlite.prepare("INSERT INTO code_snippets (id, workspace_id, title, language, code, tags_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(snippetId, user.workspaceId, parsed.data.title, parsed.data.language, parsed.data.code, JSON.stringify(parsed.data.tags), now, now);
    audit(sqlite, user, "dev.snippet.create", "snippet", snippetId);
    return reply.code(201).send({ id: snippetId, ...parsed.data, createdAt: now, updatedAt: now });
  });

  app.patch("/api/dev-studio/snippets/:id", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = CodeSnippetSchema.partial().safeParse(request.body);
    if (!parsed.success || !Object.keys(parsed.data ?? {}).length) return reply.code(400).send({ error: "Invalid snippet update." });
    const user = request.userContext!;
    const snippetId = (request.params as { id: string }).id;
    if (!sqlite.prepare("SELECT 1 FROM code_snippets WHERE id = ? AND workspace_id = ?").get(snippetId, user.workspaceId)) {
      return reply.code(404).send({ error: "Snippet not found." });
    }
    const fields = Object.entries(parsed.data).map(([key, value]) => [
      key === "tags" ? "tags_json" : key,
      key === "tags" ? JSON.stringify(value) : String(value)
    ] as const);
    sqlite.prepare(`UPDATE code_snippets SET ${fields.map(([key]) => `${key} = ?`).join(", ")}, updated_at = ? WHERE id = ? AND workspace_id = ?`)
      .run(...fields.map(([, value]) => value), Date.now(), snippetId, user.workspaceId);
    audit(sqlite, user, "dev.snippet.update", "snippet", snippetId);
    return { id: snippetId, ...parsed.data };
  });

  app.delete("/api/dev-studio/snippets/:id", { preHandler: writeAccess }, async (request, reply) => {
    const user = request.userContext!;
    const snippetId = (request.params as { id: string }).id;
    const queued = requestPhase4Deletion(sqlite, user, "snippet", snippetId);
    if (!queued) return reply.code(404).send({ error: "Snippet not found." });
    return reply.code(202).send(queued);
  });

  app.get("/api/infra/endpoints", { preHandler: readAccess }, async (request) => {
    const user = request.userContext!;
    return sqlite.prepare("SELECT id, name, url, allow_local AS allowLocal, last_status AS lastStatus, last_latency_ms AS lastLatencyMs, last_checked_at AS lastCheckedAt, created_at AS createdAt FROM monitored_endpoints WHERE workspace_id = ? ORDER BY updated_at DESC")
      .all(user.workspaceId);
  });

  app.post("/api/infra/endpoints", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = MonitoredEndpointSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid monitored endpoint.", issues: parsed.error.issues });
    const user = request.userContext!;
    const now = Date.now();
    const endpointId = id();
    sqlite.prepare("INSERT INTO monitored_endpoints (id, workspace_id, name, url, allow_local, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(endpointId, user.workspaceId, parsed.data.name, parsed.data.url, parsed.data.allowLocal ? 1 : 0, now, now);
    audit(sqlite, user, "infra.endpoint.create", "monitored_endpoint", endpointId);
    return reply.code(201).send({ id: endpointId, ...parsed.data, createdAt: now });
  });

  app.patch("/api/infra/endpoints/:id", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = MonitoredEndpointSchema.partial().safeParse(request.body);
    if (!parsed.success || !Object.keys(parsed.data ?? {}).length) return reply.code(400).send({ error: "Invalid endpoint update." });
    const user = request.userContext!;
    const endpointId = (request.params as { id: string }).id;
    if (!sqlite.prepare("SELECT 1 FROM monitored_endpoints WHERE id = ? AND workspace_id = ?").get(endpointId, user.workspaceId)) {
      return reply.code(404).send({ error: "Endpoint not found." });
    }
    const fields = Object.entries(parsed.data).map(([key, value]) => [
      key === "allowLocal" ? "allow_local" : key,
      key === "allowLocal" ? Number(value) : String(value)
    ] as const);
    sqlite.prepare(`UPDATE monitored_endpoints SET ${fields.map(([key]) => `${key} = ?`).join(", ")}, updated_at = ? WHERE id = ? AND workspace_id = ?`)
      .run(...fields.map(([, value]) => value), Date.now(), endpointId, user.workspaceId);
    audit(sqlite, user, "infra.endpoint.update", "monitored_endpoint", endpointId);
    return { id: endpointId, ...parsed.data };
  });

  app.delete("/api/infra/endpoints/:id", { preHandler: writeAccess }, async (request, reply) => {
    const user = request.userContext!;
    const endpointId = (request.params as { id: string }).id;
    const queued = requestPhase4Deletion(sqlite, user, "monitored-endpoint", endpointId);
    if (!queued) return reply.code(404).send({ error: "Endpoint not found." });
    return reply.code(202).send(queued);
  });

  app.get("/api/infra/endpoints/:id/history", { preHandler: readAccess }, async (request, reply) => {
    const user = request.userContext!;
    const endpointId = (request.params as { id: string }).id;
    if (!sqlite.prepare("SELECT 1 FROM monitored_endpoints WHERE id = ? AND workspace_id = ?").get(endpointId, user.workspaceId)) {
      return reply.code(404).send({ error: "Endpoint not found." });
    }
    return sqlite.prepare("SELECT status_code AS statusCode, latency_ms AS latencyMs, ok, error, checked_at AS checkedAt FROM endpoint_checks WHERE endpoint_id = ? AND workspace_id = ? ORDER BY checked_at DESC LIMIT 50")
      .all(endpointId, user.workspaceId);
  });

  app.post("/api/infra/endpoints/:id/check", { preHandler: writeAccess }, async (request, reply) => {
    const user = request.userContext!;
    const endpointId = (request.params as { id: string }).id;
    const endpoint = sqlite.prepare("SELECT url, allow_local AS allowLocal FROM monitored_endpoints WHERE id = ? AND workspace_id = ?")
      .get(endpointId, user.workspaceId) as { url: string; allowLocal: number } | undefined;
    if (!endpoint) return reply.code(404).send({ error: "Endpoint not found." });
    const checkedAt = Date.now();
    let result: { statusCode: number | null; latencyMs: number; ok: boolean; error: string };
    try {
      const response = await safeHttpRequest(endpoint.url, { method: "GET", allowLocal: Boolean(endpoint.allowLocal), maxResponseBytes: 16 * 1024, timeoutMs: 8000 });
      result = { statusCode: response.statusCode, latencyMs: response.elapsedMs, ok: response.statusCode >= 200 && response.statusCode < 400, error: "" };
    } catch (error) {
      result = { statusCode: null, latencyMs: 0, ok: false, error: error instanceof Error ? error.message.slice(0, 300) : "Endpoint check failed." };
    }
    sqlite.prepare("INSERT INTO endpoint_checks (id, workspace_id, endpoint_id, status_code, latency_ms, ok, error, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id(), user.workspaceId, endpointId, result.statusCode, result.latencyMs, result.ok ? 1 : 0, result.error, checkedAt);
    sqlite.prepare("UPDATE monitored_endpoints SET last_status = ?, last_latency_ms = ?, last_checked_at = ?, updated_at = ? WHERE id = ? AND workspace_id = ?")
      .run(result.statusCode, result.latencyMs, checkedAt, checkedAt, endpointId, user.workspaceId);
    audit(sqlite, user, "infra.endpoint.check", "monitored_endpoint", endpointId);
    return result;
  });

  app.get("/api/infra/metrics", { preHandler: readAccess }, async () => {
    let disk: { totalBytes: number; freeBytes: number; usedBytes: number } | null = null;
    let diskError = "";
    try {
      const info = await statfs(dirname(databasePathFromUrl()));
      const totalBytes = Number(info.blocks) * Number(info.bsize);
      const freeBytes = Number(info.bavail) * Number(info.bsize);
      disk = { totalBytes, freeBytes, usedBytes: totalBytes - freeBytes };
    } catch (error) {
      diskError = error instanceof Error ? error.message : "Disk statistics are unavailable.";
    }
    return {
      cpu: { cores: cpus().length, loadAverage: loadavg() },
      memory: { totalBytes: totalmem(), freeBytes: freemem(), usedBytes: totalmem() - freemem() },
      uptimeSeconds: uptime(),
      disk,
      diskError
    };
  });

  app.get("/api/runtime/providers", { preHandler: readAccess }, async (_request, reply) => {
    try {
      return providerList().map(({ id: providerId, name, url, configured }) => ({
        id: providerId, name, configured, endpoint: providerEndpoint(url)
      }));
    } catch {
      return reply.code(503).send({ error: "A configured provider base URL is invalid." });
    }
  });

  app.post("/api/runtime/providers/:provider/test", { preHandler: writeAccess }, async (request, reply) => {
    const provider = providerList().find((item) => item.id === (request.params as { provider: string }).provider);
    if (!provider) return reply.code(404).send({ error: "Provider adapter is not supported." });
    if (!provider.configured) return reply.code(400).send({ error: "Provider is not configured in the API environment." });
    let url = provider.url;
    const headers: Record<string, string> = {};
    if (provider.id === "ollama") url = new URL("/api/tags", provider.url).toString();
    if (provider.id === "openai") {
      url = `${provider.url.replace(/\/$/, "")}/models`;
      headers.authorization = `Bearer ${provider.key}`;
    }
    if (provider.id === "anthropic") {
      headers["x-api-key"] = provider.key;
      headers["anthropic-version"] = "2023-06-01";
    }
    if (provider.id === "gemini") headers["x-goog-api-key"] = provider.key;
    try {
      const result = await safeHttpRequest(url, {
        method: "GET", headers, allowLocal: provider.id === "ollama" || provider.id === "openai",
        maxResponseBytes: 32 * 1024, timeoutMs: 5000
      });
      return { connected: result.statusCode >= 200 && result.statusCode < 500, status: result.statusCode, timingMs: result.elapsedMs };
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Provider connection test failed." });
    }
  });
}
