import type { FastifyInstance } from "fastify";
import { randomBytes } from "node:crypto";
import { DeviceSchema } from "@orbita/shared";
import type { openDatabase } from "@orbita/db";
import { requireRoles, type UserContext } from "../auth.js";
import { safeHttpRequest } from "../services/phase4.js";
import { requestPhase4Deletion } from "../services/phase4-approval.js";

type Sqlite = Awaited<ReturnType<typeof openDatabase>>["sqlite"];
const readAccess = requireRoles(["Owner", "Member", "Client"]);
const writeAccess = requireRoles(["Owner", "Member"]);
const id = () => randomBytes(16).toString("hex");

function audit(sqlite: Sqlite, user: UserContext, action: string, type: string, entityId: string) {
  sqlite.prepare(`INSERT INTO audit_logs (id, workspace_id, actor_id, action, entity_type, entity_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id(), user.workspaceId, user.id, action, type, entityId, Date.now());
}

export async function registerDeviceRoutes(app: FastifyInstance, sqlite: Sqlite) {
  app.get("/api/devices", { preHandler: readAccess }, async (request) => {
    return sqlite.prepare(`SELECT id, name, endpoint, allow_local AS allowLocal, status, last_seen_at AS lastSeenAt,
      last_status_code AS lastStatusCode, created_at AS createdAt, updated_at AS updatedAt
      FROM devices WHERE workspace_id = ? ORDER BY updated_at DESC`).all(request.userContext!.workspaceId);
  });

  app.post("/api/devices", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = DeviceSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid device record.", issues: parsed.error.issues });
    const user = request.userContext!;
    const now = Date.now();
    const deviceId = id();
    sqlite.prepare(`INSERT INTO devices (id, workspace_id, name, endpoint, allow_local, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(deviceId, user.workspaceId, parsed.data.name, parsed.data.endpoint,
      parsed.data.allowLocal ? 1 : 0, now, now);
    audit(sqlite, user, "device.create", "device", deviceId);
    return reply.code(201).send({ id: deviceId, ...parsed.data, status: "unknown", createdAt: now });
  });

  app.patch("/api/devices/:id", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = DeviceSchema.partial().safeParse(request.body);
    if (!parsed.success || !Object.keys(parsed.data ?? {}).length) return reply.code(400).send({ error: "Invalid device update." });
    const user = request.userContext!;
    const deviceId = (request.params as { id: string }).id;
    if (!sqlite.prepare("SELECT 1 FROM devices WHERE id = ? AND workspace_id = ?").get(deviceId, user.workspaceId)) {
      return reply.code(404).send({ error: "Device not found." });
    }
    const fields = Object.entries(parsed.data).map(([key, value]) => [
      key === "allowLocal" ? "allow_local" : key,
      key === "allowLocal" ? Number(value) : String(value)
    ] as const);
    sqlite.prepare(`UPDATE devices SET ${fields.map(([key]) => `${key} = ?`).join(", ")}, updated_at = ? WHERE id = ? AND workspace_id = ?`)
      .run(...fields.map(([, value]) => value), Date.now(), deviceId, user.workspaceId);
    audit(sqlite, user, "device.update", "device", deviceId);
    return { id: deviceId, ...parsed.data };
  });

  app.delete("/api/devices/:id", { preHandler: writeAccess }, async (request, reply) => {
    const user = request.userContext!;
    const deviceId = (request.params as { id: string }).id;
    const queued = requestPhase4Deletion(sqlite, user, "device", deviceId);
    if (!queued) return reply.code(404).send({ error: "Device not found." });
    return reply.code(202).send(queued);
  });

  app.get("/api/devices/:id/history", { preHandler: readAccess }, async (request, reply) => {
    const user = request.userContext!;
    const deviceId = (request.params as { id: string }).id;
    if (!sqlite.prepare("SELECT 1 FROM devices WHERE id = ? AND workspace_id = ?").get(deviceId, user.workspaceId)) {
      return reply.code(404).send({ error: "Device not found." });
    }
    return sqlite.prepare("SELECT status_code AS statusCode, latency_ms AS latencyMs, ok, error, checked_at AS checkedAt FROM device_checks WHERE device_id = ? AND workspace_id = ? ORDER BY checked_at DESC LIMIT 50")
      .all(deviceId, user.workspaceId);
  });

  app.post("/api/devices/:id/check", { preHandler: writeAccess }, async (request, reply) => {
    const user = request.userContext!;
    const deviceId = (request.params as { id: string }).id;
    const device = sqlite.prepare("SELECT endpoint, allow_local AS allowLocal FROM devices WHERE id = ? AND workspace_id = ?")
      .get(deviceId, user.workspaceId) as { endpoint: string; allowLocal: number } | undefined;
    if (!device) return reply.code(404).send({ error: "Device not found." });
    const checkedAt = Date.now();
    let result: { statusCode: number | null; latencyMs: number; ok: boolean; error: string };
    try {
      const response = await safeHttpRequest(device.endpoint, {
        method: "GET", allowLocal: Boolean(device.allowLocal), maxResponseBytes: 16 * 1024, timeoutMs: 5000
      });
      result = { statusCode: response.statusCode, latencyMs: response.elapsedMs, ok: response.statusCode >= 200 && response.statusCode < 400, error: "" };
    } catch (error) {
      result = { statusCode: null, latencyMs: 0, ok: false, error: error instanceof Error ? error.message.slice(0, 300) : "Device heartbeat check failed." };
    }
    const status = result.ok ? "online" : "offline";
    sqlite.prepare(`INSERT INTO device_checks (id, workspace_id, device_id, status_code, latency_ms, ok, error, checked_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id(), user.workspaceId, deviceId, result.statusCode,
      result.latencyMs, result.ok ? 1 : 0, result.error, checkedAt);
    sqlite.prepare(`UPDATE devices SET status = ?, last_seen_at = CASE WHEN ? = 1 THEN ? ELSE last_seen_at END,
      last_status_code = ?, updated_at = ? WHERE id = ? AND workspace_id = ?`)
      .run(status, result.ok ? 1 : 0, checkedAt, result.statusCode, checkedAt, deviceId, user.workspaceId);
    audit(sqlite, user, "device.check", "device", deviceId);
    return { ...result, status, lastSeenAt: result.ok ? checkedAt : null };
  });
}
