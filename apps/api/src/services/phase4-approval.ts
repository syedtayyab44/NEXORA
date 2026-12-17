import { randomBytes } from "node:crypto";
import type { openDatabase } from "@orbita/db";
import type { UserContext } from "../auth.js";

type Sqlite = Awaited<ReturnType<typeof openDatabase>>["sqlite"];

const deletableResources = {
  "api-collection": { table: "api_collections", label: "API collection" },
  "api-environment": { table: "api_environments", label: "API environment" },
  "environment-variable": { table: "api_environment_variables", label: "environment variable" },
  "api-request": { table: "api_saved_requests", label: "saved request" },
  snippet: { table: "code_snippets", label: "code snippet" },
  "monitored-endpoint": { table: "monitored_endpoints", label: "monitored endpoint" },
  "notification-app": { table: "notification_apps", label: "notification app" },
  "media-item": { table: "media_items", label: "media item" },
  showcase: { table: "showcases", label: "showcase" },
  "block-rule": { table: "block_rules", label: "block rule" },
  device: { table: "devices", label: "device" }
} as const;

export type Phase4DeleteResource = keyof typeof deletableResources;
const id = () => randomBytes(16).toString("hex");

function writeAudit(sqlite: Sqlite, workspaceId: string, actorId: string, action: string, type: string, entityId: string) {
  sqlite.prepare(`INSERT INTO audit_logs (id, workspace_id, actor_id, action, entity_type, entity_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id(), workspaceId, actorId, action, type, entityId, Date.now());
}

export function requestPhase4Deletion(sqlite: Sqlite, user: UserContext, resource: Phase4DeleteResource, recordId: string) {
  if (!/^[a-f0-9]{32}$/.test(recordId)) return undefined;
  const { table, label } = deletableResources[resource];
  if (!sqlite.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND workspace_id = ?`).get(recordId, user.workspaceId)) return undefined;
  const approvalId = id();
  const now = Date.now();
  const payload = JSON.stringify({ action: "delete_phase4_record", resource, recordId });
  sqlite.prepare(`INSERT INTO approvals (id, workspace_id, type, title, description, payload, status, requested_by, created_at)
    VALUES (?, ?, 'scheduled_action', ?, ?, ?, 'pending', ?, ?)`)
    .run(approvalId, user.workspaceId, `Delete ${label}`, "Review this workspace record deletion before it is applied.", payload, user.id, now);
  writeAudit(sqlite, user.workspaceId, user.id, "approval.request", "approval", approvalId);
  return { approvalId };
}

export function executePhase4Deletion(sqlite: Sqlite, user: UserContext, payload: Record<string, unknown>) {
  if (payload.action !== "delete_phase4_record" || typeof payload.resource !== "string" ||
      typeof payload.recordId !== "string" || !Object.prototype.hasOwnProperty.call(deletableResources, payload.resource)) return false;
  const resource = payload.resource as Phase4DeleteResource;
  if (!/^[a-f0-9]{32}$/.test(payload.recordId)) throw new Error("Deletion approval contains an invalid record identifier.");
  const { table } = deletableResources[resource];
  sqlite.prepare(`DELETE FROM ${table} WHERE id = ? AND workspace_id = ?`).run(payload.recordId, user.workspaceId);
  if (!Number(sqlite.prepare("SELECT changes() AS count").get()?.count)) {
    throw new Error("The approved record no longer exists in this workspace.");
  }
  writeAudit(sqlite, user.workspaceId, user.id, `phase4.${resource}.delete`, resource, payload.recordId);
  return true;
}
