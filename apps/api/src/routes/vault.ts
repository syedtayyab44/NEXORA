import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  BackupRestoreRequestSchema,
  FileMoveRequestSchema,
  FileRenameRequestSchema
} from "@orbita/shared";
import { databasePathFromUrl, type openDatabase } from "@orbita/db";
import { randomBytes, createCipheriv, createDecipheriv, createHash, timingSafeEqual } from "node:crypto";
import {
  createWriteStream, existsSync, lstatSync, mkdirSync, readFileSync,
  renameSync, rmSync, statSync, writeFileSync
} from "node:fs";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, extname, relative, resolve, sep } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { requireRoles, type UserContext } from "../auth.js";

type Sqlite = Awaited<ReturnType<typeof openDatabase>>["sqlite"];

function id() {
  return randomBytes(16).toString("hex");
}

function baseDataDirectory() {
  return dirname(databasePathFromUrl());
}

function workspaceFilesDirectory(workspaceId: string) {
  if (!/^[a-f0-9]{32}$/.test(workspaceId)) throw new Error("Invalid workspace identifier.");
  return resolve(baseDataDirectory(), "files", workspaceId);
}

function ensureFilesRoot() {
  const root = resolve(baseDataDirectory(), "files");
  if (existsSync(root) && (lstatSync(root).isSymbolicLink() || !lstatSync(root).isDirectory())) {
    throw new Error("Workspace file root must be a regular directory.");
  }
  mkdirSync(root, { recursive: true });
  return root;
}

function backupDirectory() {
  return resolve(baseDataDirectory(), "backups");
}

function ensureBackupDirectory() {
  const directory = backupDirectory();
  if (existsSync(directory) && (lstatSync(directory).isSymbolicLink() || !lstatSync(directory).isDirectory())) {
    throw new Error("Backup location must be a regular directory.");
  }
  mkdirSync(directory, { recursive: true });
  return directory;
}

function safeFilename(filename: string) {
  const leafName = filename.replace(/^.*[\\/]/, "");
  const cleaned = leafName.replace(/[<>:"|?*\x00-\x1f]/g, "_").slice(0, 180);
  return cleaned || "upload";
}

function requestedFilename(filename: string) {
  if (filename === "." || filename === ".." || filename.includes("/") || filename.includes("\\") ||
      filename.includes("\0") || filename.trim() !== filename) {
    throw new Error("Filename must be a single path-free name.");
  }
  return safeFilename(filename);
}

function normalizedFolderPath(folderPath: string) {
  if (folderPath.includes("\\") || folderPath.includes("\0") || folderPath.startsWith("/") || folderPath.endsWith("/")) {
    throw new Error("Folder path must use safe relative path segments.");
  }
  if (folderPath === "") return "";
  const segments = folderPath.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === ".." || !/^[\p{L}\p{N} _.-]{1,80}$/u.test(segment))) {
    throw new Error("Folder path contains an invalid segment.");
  }
  return segments.join("/");
}

function safeStorageKey(storageKey: unknown) {
  if (typeof storageKey !== "string" || !/^[a-f0-9]{32}(?:\.[a-z0-9]{1,15})?$/.test(storageKey)) {
    throw new Error("Invalid stored file path.");
  }
  return storageKey;
}

function checkedFilePath(workspaceId: string, storageKey: unknown) {
  const directory = workspaceFilesDirectory(workspaceId);
  const filesRoot = resolve(baseDataDirectory(), "files");
  if (existsSync(filesRoot) && (lstatSync(filesRoot).isSymbolicLink() || !lstatSync(filesRoot).isDirectory())) {
    throw new Error("Workspace file root must be a regular directory.");
  }
  const filePath = resolve(directory, safeStorageKey(storageKey));
  const relativePath = relative(directory, filePath);
  if (!relativePath || relativePath.startsWith(`..${sep}`) || relativePath === ".." || relativePath.includes(sep)) {
    throw new Error("Invalid stored file path.");
  }
  if (existsSync(directory) && lstatSync(directory).isSymbolicLink()) throw new Error("Workspace file directory cannot be a symbolic link.");
  if (existsSync(filePath)) {
    const info = lstatSync(filePath);
    if (info.isSymbolicLink() || !info.isFile()) throw new Error("Stored file is not a regular file.");
  }
  return filePath;
}

function backupKey(): Buffer | undefined {
  const value = process.env.BACKUP_ENCRYPTION_KEY;
  if (!value) return undefined;
  if (!/^[0-9a-fA-F]{64}$/.test(value)) {
    throw new Error("BACKUP_ENCRYPTION_KEY must be exactly 64 hexadecimal characters.");
  }
  return Buffer.from(value, "hex");
}

function audit(sqlite: Sqlite, request: FastifyRequest, action: string, entityId: string, entityType = "file") {
  const user = request.userContext!;
  writeAudit(sqlite, user.workspaceId, user.id, action, entityType, entityId);
}

function writeAudit(sqlite: Sqlite, workspaceId: string, actorId: string, action: string, entityType: string, entityId: string) {
  sqlite.prepare(`
    INSERT INTO audit_logs (id, workspace_id, actor_id, action, entity_type, entity_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(id(), workspaceId, actorId, action, entityType, entityId, Date.now());
}

function unconfigured(reply: FastifyReply) {
  return reply.code(503).send({ error: "Set BACKUP_ENCRYPTION_KEY to enable encrypted backups." });
}

type SnapshotTable = { table: string; columns: string[] };
const snapshotTables: SnapshotTable[] = [
  { table: "agents", columns: ["id", "workspace_id", "name", "role", "model", "allowed_tools", "skill_files", "enabled", "created_at", "updated_at"] },
  { table: "agent_memories", columns: ["id", "workspace_id", "scope", "scope_id", "title", "content", "tags", "created_at", "updated_at"] },
  { table: "workflows", columns: ["id", "workspace_id", "name", "trigger_type", "condition_json", "action_type", "enabled", "created_at"] },
  { table: "projects", columns: ["id", "workspace_id", "name", "description", "status", "created_at", "updated_at"] },
  { table: "tasks", columns: ["id", "workspace_id", "project_id", "title", "description", "status", "priority", "assignee", "due_at", "created_at", "updated_at"] },
  { table: "leads", columns: ["id", "workspace_id", "name", "email", "company", "source", "source_detail", "score", "status", "created_at"] },
  { table: "suppression_list", columns: ["id", "workspace_id", "email", "reason", "source", "created_at"] },
  { table: "tickets", columns: ["id", "workspace_id", "subject", "requester", "body", "status", "created_at", "updated_at", "sla_due_at"] },
  { table: "canned_replies", columns: ["id", "workspace_id", "title", "body", "created_at", "updated_at"] },
  { table: "milestones", columns: ["id", "workspace_id", "project_id", "title", "description", "achieved_at", "created_at"] },
  { table: "lead_audits", columns: ["id", "workspace_id", "lead_id", "url", "result_json", "created_at"] },
  { table: "documents", columns: ["id", "workspace_id", "title", "slug", "content", "tags", "version", "created_by", "created_at", "updated_at"] },
  { table: "document_versions", columns: ["id", "workspace_id", "document_id", "version", "content", "created_by", "created_at"] },
  { table: "reading_items", columns: ["id", "workspace_id", "kind", "title", "source_url", "progress", "status", "created_at", "updated_at"] },
  { table: "highlights", columns: ["id", "workspace_id", "reading_item_id", "quote", "note", "location", "created_at"] },
  { table: "brag_entries", columns: ["id", "workspace_id", "week_start", "markdown", "updated_at"] },
  { table: "outreach_drafts", columns: ["id", "workspace_id", "lead_id", "approval_id", "recipient", "subject", "body", "status", "created_at", "updated_at"] },
  { table: "ticket_reply_drafts", columns: ["id", "workspace_id", "ticket_id", "approval_id", "body", "status", "created_at", "updated_at"] },
  { table: "files_meta", columns: ["id", "workspace_id", "original_name", "storage_key", "mime_type", "size", "created_at", "folder_path"] },
  { table: "media_items", columns: ["id", "workspace_id", "file_id", "title", "alt_text", "created_at", "updated_at"] },
  { table: "api_collections", columns: ["id", "workspace_id", "name", "description", "created_at", "updated_at"] },
  { table: "api_environments", columns: ["id", "workspace_id", "name", "created_at", "updated_at"] },
  { table: "api_environment_variables", columns: ["id", "workspace_id", "environment_id", "name", "value", "is_secret", "created_at", "updated_at"] },
  { table: "api_saved_requests", columns: ["id", "workspace_id", "collection_id", "environment_id", "name", "method", "url", "headers_json", "params_json", "body", "created_at", "updated_at"] },
  { table: "code_snippets", columns: ["id", "workspace_id", "title", "language", "code", "tags_json", "created_at", "updated_at"] },
  { table: "monitored_endpoints", columns: ["id", "workspace_id", "name", "url", "allow_local", "last_status", "last_latency_ms", "last_checked_at", "created_at", "updated_at"] },
  { table: "endpoint_checks", columns: ["id", "workspace_id", "endpoint_id", "status_code", "latency_ms", "ok", "error", "checked_at"] },
  { table: "notification_apps", columns: ["id", "workspace_id", "name", "token_hash", "webhook_url", "webhook_enabled", "created_at", "updated_at"] },
  { table: "notifications", columns: ["id", "workspace_id", "app_id", "title", "message", "priority", "created_at"] },
  { table: "notification_deliveries", columns: ["id", "workspace_id", "notification_id", "status", "status_code", "latency_ms", "error", "created_at"] },
  { table: "phishing_scans", columns: ["id", "workspace_id", "submitted_text", "risk_score", "explanations_json", "created_at"] },
  { table: "block_rules", columns: ["id", "workspace_id", "kind", "value", "reason", "enabled", "created_at", "updated_at"] },
  { table: "devices", columns: ["id", "workspace_id", "name", "endpoint", "allow_local", "status", "last_seen_at", "last_status_code", "created_at", "updated_at"] },
  { table: "device_checks", columns: ["id", "workspace_id", "device_id", "status_code", "latency_ms", "ok", "error", "checked_at"] },
  { table: "showcases", columns: ["id", "workspace_id", "source_type", "source_id", "format", "title", "content", "created_at"] },
  { table: "settings", columns: ["id", "workspace_id", "key", "value", "updated_at"] },
  { table: "approvals", columns: ["id", "workspace_id", "type", "title", "description", "payload", "status", "requested_by", "created_at", "reviewed_at"] }
];

type WorkspaceSnapshot = {
  format: "orbita-workspace-snapshot-v1";
  workspaceId: string;
  createdAt: number;
  tables: Record<string, Record<string, unknown>[]>;
  files: { storageKey: string; contents: string }[];
};

function captureSnapshot(sqlite: Sqlite, workspaceId: string): WorkspaceSnapshot {
  const tables: Record<string, Record<string, unknown>[]> = {};
  for (const { table } of snapshotTables) {
    tables[table] = sqlite.prepare(`SELECT * FROM ${table} WHERE workspace_id = ?`).all(workspaceId);
  }
  const files = (tables.files_meta ?? []).map((file) => {
    const contents = readFileSync(checkedFilePath(workspaceId, file.storage_key));
    return { storageKey: safeStorageKey(file.storage_key), contents: contents.toString("base64") };
  });
  return { format: "orbita-workspace-snapshot-v1", workspaceId, createdAt: Date.now(), tables, files };
}

function validateSnapshot(cleartext: Buffer, workspaceId: string): WorkspaceSnapshot {
  let value: unknown;
  try {
    value = JSON.parse(cleartext.toString("utf8"));
  } catch {
    throw new Error("Workspace snapshot data is invalid.");
  }
  if (!value || typeof value !== "object") throw new Error("Workspace snapshot data is invalid.");
  const snapshot = value as Partial<WorkspaceSnapshot>;
  if (snapshot.format !== "orbita-workspace-snapshot-v1" || snapshot.workspaceId !== workspaceId ||
      !snapshot.tables || typeof snapshot.tables !== "object" || !Array.isArray(snapshot.files)) {
    throw new Error("Snapshot does not match this workspace or a supported format.");
  }
  const allowedTables = new Set(snapshotTables.map(({ table }) => table));
  for (const [table, rows] of Object.entries(snapshot.tables)) {
    if (!allowedTables.has(table) || !Array.isArray(rows) || rows.length > 100_000) {
      throw new Error("Snapshot contains unsupported or oversized table data.");
    }
    const columns = snapshotTables.find((item) => item.table === table)!.columns;
    for (const row of rows) {
      if (!row || typeof row !== "object" || (row as Record<string, unknown>).workspace_id !== workspaceId ||
          Object.keys(row).some((key) => !columns.includes(key)) ||
          columns.some((key) => !Object.prototype.hasOwnProperty.call(row, key))) {
        throw new Error("Snapshot contains invalid workspace records.");
      }
    }
  }
  const metadata = snapshot.tables.files_meta ?? [];
  const metadataByKey = new Map(metadata.map((file) => [safeStorageKey(file.storage_key), Number(file.size)]));
  if (snapshot.files.length !== metadata.length) throw new Error("Snapshot file metadata does not match its file contents.");
  for (const file of snapshot.files) {
    if (!file || typeof file.contents !== "string" || !metadataByKey.has(safeStorageKey(file.storageKey))) {
      throw new Error("Snapshot contains an invalid file entry.");
    }
    const decoded = Buffer.from(file.contents, "base64");
    if (decoded.toString("base64") !== file.contents || decoded.length !== metadataByKey.get(file.storageKey)) {
      throw new Error("Snapshot contains invalid encoded file data.");
    }
  }
  return snapshot as WorkspaceSnapshot;
}

function encryptSnapshot(snapshot: WorkspaceSnapshot, key: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(snapshot)), cipher.final()]);
  return Buffer.concat([Buffer.from("OBW1"), iv, cipher.getAuthTag(), encrypted]);
}

function decryptSnapshot(packed: Buffer, key: Buffer, workspaceId: string): WorkspaceSnapshot {
  if (packed.length < 32 || packed.subarray(0, 4).toString() !== "OBW1") {
    throw new Error("Backup format does not support workspace restore.");
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, packed.subarray(4, 16));
    decipher.setAuthTag(packed.subarray(16, 32));
    return validateSnapshot(Buffer.concat([decipher.update(packed.subarray(32)), decipher.final()]), workspaceId);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Snapshot")) throw error;
    throw new Error("Backup decryption verification failed.");
  }
}

function verifyLegacyDatabaseSnapshot(packed: Buffer, key: Buffer) {
  if (packed.length < 32 || packed.subarray(0, 4).toString() !== "OBK1") {
    throw new Error("Backup format is invalid.");
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, packed.subarray(4, 16));
    decipher.setAuthTag(packed.subarray(16, 32));
    return Buffer.concat([decipher.update(packed.subarray(32)), decipher.final()]).length;
  } catch {
    throw new Error("Backup decryption verification failed.");
  }
}

function checkedBackupFile(backupId: string, storageKey: unknown) {
  if (!/^[a-f0-9]{32}$/.test(backupId) || storageKey !== `${backupId}.orbita`) {
    throw new Error("Invalid stored backup path.");
  }
  const directory = backupDirectory();
  if (existsSync(directory) && (lstatSync(directory).isSymbolicLink() || !lstatSync(directory).isDirectory())) {
    throw new Error("Backup location must be a regular directory.");
  }
  const path = resolve(directory, `${backupId}.orbita`);
  if (dirname(path) !== directory) throw new Error("Invalid stored backup path.");
  if (existsSync(path) && (lstatSync(path).isSymbolicLink() || !lstatSync(path).isFile())) {
    throw new Error("Stored backup is not a regular file.");
  }
  return path;
}

function readVerifiedSnapshot(sqlite: Sqlite, backupId: string, workspaceId: string, key: Buffer) {
  const backup = sqlite.prepare("SELECT storage_key AS storageKey, checksum FROM backups WHERE id = ? AND workspace_id = ?")
    .get(backupId, workspaceId);
  if (!backup) throw new Error("Backup not found.");
  const backupPath = checkedBackupFile(backupId, backup.storageKey);
  if (statSync(backupPath).size > 128 * 1024 * 1024) throw new Error("Backup exceeds the 128 MB verification limit.");
  const packed = readFileSync(backupPath);
  const actual = createHash("sha256").update(packed).digest();
  const stored = Buffer.from(String(backup.checksum), "hex");
  if (stored.length !== actual.length || !timingSafeEqual(stored, actual)) throw new Error("Backup checksum verification failed.");
  return { packed, snapshot: decryptSnapshot(packed, key, workspaceId) };
}

function applySnapshot(sqlite: Sqlite, snapshot: WorkspaceSnapshot) {
  const workspaceId = snapshot.workspaceId;
  const restoreTables = snapshotTables.filter(({ table }) => table !== "approvals");
  sqlite.transaction(() => {
    for (const { table } of [...restoreTables].reverse()) {
      sqlite.prepare(`DELETE FROM ${table} WHERE workspace_id = ?`).run(workspaceId);
    }
    const approvalColumns = snapshotTables.find(({ table }) => table === "approvals")!.columns;
    const approvals = sqlite.prepare(`
      INSERT OR IGNORE INTO approvals (id, workspace_id, type, title, description, payload, status, requested_by, created_at, reviewed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const row of snapshot.tables.approvals ?? []) {
      approvals.run(...approvalColumns.map((column) => row[column] as string | number | null | Uint8Array));
    }
    for (const { table, columns } of restoreTables) {
      const rows = snapshot.tables[table] ?? [];
      const statement = sqlite.prepare(
        `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`
      );
      for (const row of rows) statement.run(...columns.map((column) => row[column] as string | number | null | Uint8Array));
    }
    sqlite.prepare(`
      UPDATE outreach_drafts
      SET status = COALESCE((SELECT CASE status WHEN 'approved' THEN 'approved' WHEN 'rejected' THEN 'rejected' ELSE 'pending' END
        FROM approvals WHERE approvals.id = outreach_drafts.approval_id), status),
          body = COALESCE((SELECT payload FROM approvals WHERE approvals.id = outreach_drafts.approval_id), body)
      WHERE workspace_id = ?
    `).run(workspaceId);
    sqlite.prepare(`
      UPDATE ticket_reply_drafts
      SET status = COALESCE((SELECT CASE status WHEN 'approved' THEN 'approved' WHEN 'rejected' THEN 'rejected' ELSE 'pending' END
        FROM approvals WHERE approvals.id = ticket_reply_drafts.approval_id), status),
          body = COALESCE((SELECT payload FROM approvals WHERE approvals.id = ticket_reply_drafts.approval_id), body)
      WHERE workspace_id = ?
    `).run(workspaceId);
  })();
}

function replaceWorkspaceFiles(workspaceId: string, backupId: string, snapshot: WorkspaceSnapshot, restoreDatabase: () => void) {
  const directory = workspaceFilesDirectory(workspaceId);
  const stageDirectory = `${directory}.restore-${backupId}`;
  const previousDirectory = `${directory}.previous-${backupId}`;
  ensureFilesRoot();
  if (existsSync(stageDirectory) || existsSync(previousDirectory)) throw new Error("A previous restore operation needs manual cleanup.");
  mkdirSync(stageDirectory, { recursive: false });
  try {
    for (const file of snapshot.files) {
      const path = resolve(stageDirectory, safeStorageKey(file.storageKey));
      if (dirname(path) !== stageDirectory) throw new Error("Invalid file path in workspace snapshot.");
      writeFileSync(path, Buffer.from(file.contents, "base64"), { flag: "wx", mode: 0o600 });
    }
    if (existsSync(directory)) {
      if (lstatSync(directory).isSymbolicLink() || !lstatSync(directory).isDirectory()) {
        throw new Error("Workspace file location is not a regular directory.");
      }
      renameSync(directory, previousDirectory);
    }
    try {
      renameSync(stageDirectory, directory);
    } catch (error) {
      if (existsSync(previousDirectory)) renameSync(previousDirectory, directory);
      throw error;
    }
    try {
      restoreDatabase();
    } catch (error) {
      rmSync(directory, { recursive: true, force: true });
      if (existsSync(previousDirectory)) renameSync(previousDirectory, directory);
      throw error;
    }
    if (existsSync(previousDirectory)) rmSync(previousDirectory, { recursive: true, force: true });
  } catch (error) {
    if (existsSync(stageDirectory)) rmSync(stageDirectory, { recursive: true, force: true });
    throw error;
  }
}

export function executeFileApproval(sqlite: Sqlite, user: UserContext, payload: Record<string, unknown>) {
  const action = payload.action;
  const fileId = payload.fileId;
  if (!["rename", "move", "delete"].includes(String(action)) || typeof fileId !== "string" || !/^[a-f0-9]{32}$/.test(fileId)) {
    throw new Error("File approval action is invalid.");
  }
  const file = sqlite.prepare("SELECT storage_key AS storageKey FROM files_meta WHERE id = ? AND workspace_id = ?")
    .get(fileId, user.workspaceId);
  if (!file) throw new Error("File no longer exists in this workspace.");
  const filePath = checkedFilePath(user.workspaceId, file.storageKey);
  if (action === "rename") {
    const name = requestedFilename(String(payload.originalName ?? ""));
    sqlite.prepare("UPDATE files_meta SET original_name = ? WHERE id = ? AND workspace_id = ?")
      .run(name, fileId, user.workspaceId);
    writeAudit(sqlite, user.workspaceId, user.id, "file.rename", "file", fileId);
  } else if (action === "move") {
    const folderPath = normalizedFolderPath(String(payload.folderPath ?? ""));
    sqlite.prepare("UPDATE files_meta SET folder_path = ? WHERE id = ? AND workspace_id = ?")
      .run(folderPath, fileId, user.workspaceId);
    writeAudit(sqlite, user.workspaceId, user.id, "file.move", "file", fileId);
  } else {
    if (existsSync(filePath)) rmSync(filePath);
    sqlite.prepare("DELETE FROM files_meta WHERE id = ? AND workspace_id = ?").run(fileId, user.workspaceId);
    writeAudit(sqlite, user.workspaceId, user.id, "file.delete", "file", fileId);
  }
}

export function executeBackupRestore(sqlite: Sqlite, user: UserContext, payload: Record<string, unknown>) {
  if (payload.action !== "restore_workspace_backup" || typeof payload.backupId !== "string") {
    throw new Error("Backup restore approval is invalid.");
  }
  if (payload.confirmWorkspaceName !== user.workspaceName) {
    throw new Error("Workspace name confirmation is required before restore approval.");
  }
  const key = backupKey();
  if (!key) throw new Error("Set BACKUP_ENCRYPTION_KEY to enable encrypted backups.");
  const { snapshot } = readVerifiedSnapshot(sqlite, payload.backupId, user.workspaceId, key);
  replaceWorkspaceFiles(user.workspaceId, payload.backupId, snapshot, () => applySnapshot(sqlite, snapshot));
  writeAudit(sqlite, user.workspaceId, user.id, "backup.restore", "backup", payload.backupId);
}

export function readWorkspaceFile(sqlite: Sqlite, workspaceId: string, fileId: string) {
  const file = resolveWorkspaceFile(sqlite, workspaceId, fileId);
  if (!file) return undefined;
  return { ...file, contents: readFileSync(file.path) };
}

export function resolveWorkspaceFile(sqlite: Sqlite, workspaceId: string, fileId: string) {
  if (!/^[a-f0-9]{32}$/.test(fileId)) return undefined;
  const file = sqlite.prepare(`
    SELECT id, original_name AS originalName, storage_key AS storageKey, mime_type AS mimeType,
           size, folder_path AS folderPath
    FROM files_meta WHERE id = ? AND workspace_id = ?
  `).get(fileId, workspaceId);
  if (!file) return undefined;
  const path = checkedFilePath(workspaceId, file.storageKey);
  if (!existsSync(path)) throw new Error("Stored file is missing.");
  return { metadata: file, path };
}

export function saveGeneratedFile(sqlite: Sqlite, user: UserContext, filename: string, mimeType: string, contents: Uint8Array) {
  const fileId = id();
  const originalName = requestedFilename(filename);
  const extension = extname(originalName).toLowerCase().replace(/[^a-z0-9.]/g, "").slice(0, 16);
  const storageKey = `${fileId}${extension}`;
  const directory = workspaceFilesDirectory(user.workspaceId);
  ensureFilesRoot();
  mkdirSync(directory, { recursive: true });
  if (lstatSync(directory).isSymbolicLink()) throw new Error("Workspace file directory cannot be a symbolic link.");
  const filePath = checkedFilePath(user.workspaceId, storageKey);
  writeFileSync(filePath, contents, { flag: "wx", mode: 0o600 });
  try {
    sqlite.prepare(`
      INSERT INTO files_meta (id, workspace_id, original_name, storage_key, mime_type, size, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(fileId, user.workspaceId, originalName, storageKey, mimeType, contents.byteLength, Date.now());
  } catch (error) {
    unlinkSyncSafe(filePath);
    throw error;
  }
  writeAudit(sqlite, user.workspaceId, user.id, "file.generated", "file", fileId);
  return { id: fileId, originalName, mimeType, size: contents.byteLength };
}

function unlinkSyncSafe(filePath: string) {
  if (existsSync(filePath)) rmSync(filePath);
}

export async function registerVaultRoutes(app: FastifyInstance, sqlite: Sqlite) {
  const readAccess = requireRoles(["Owner", "Member", "Client"]);
  const writeAccess = requireRoles(["Owner", "Member"]);

  app.get("/api/files", { preHandler: readAccess }, async (request) => {
    const user = request.userContext!;
    return sqlite.prepare(`
      SELECT id, original_name AS originalName, mime_type AS mimeType, size,
             folder_path AS folderPath, created_at AS createdAt
      FROM files_meta WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 500
    `).all(user.workspaceId);
  });

  app.post("/api/files", { preHandler: writeAccess }, async (request, reply) => {
    const part = await request.file();
    if (!part) return reply.code(400).send({ error: "Choose one file to upload." });
    const user = request.userContext!;
    const fileId = id();
    const originalName = safeFilename(part.filename);
    const extension = extname(originalName).toLowerCase().replace(/[^a-z0-9.]/g, "").slice(0, 16);
    const storageKey = `${fileId}${extension}`;
    ensureFilesRoot();
    const directory = workspaceFilesDirectory(user.workspaceId);
    const filePath = checkedFilePath(user.workspaceId, storageKey);
    const safeMime = /^[\w.+-]+\/[\w.+-]+$/.test(part.mimetype) ? part.mimetype : "application/octet-stream";
    let size = 0;
    const byteCounter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length;
        callback(null, chunk);
      }
    });

    await mkdir(directory, { recursive: true });
    if (lstatSync(directory).isSymbolicLink()) return reply.code(400).send({ error: "Workspace file directory cannot be a symbolic link." });
    await pipeline(part.file, byteCounter, createWriteStream(filePath, { flags: "wx", mode: 0o600 }));
    if (part.file.truncated) {
      await unlink(filePath);
      return reply.code(413).send({ error: "File exceeds the 25 MB upload limit." });
    }

    try {
      sqlite.prepare(`
        INSERT INTO files_meta (id, workspace_id, original_name, storage_key, mime_type, size, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(fileId, user.workspaceId, originalName, storageKey, safeMime, size, Date.now());
    } catch (error) {
      await unlink(filePath);
      throw error;
    }
    audit(sqlite, request, "file.upload", fileId);
    return reply.code(201).send({ id: fileId, originalName, mimeType: safeMime, size });
  });

  app.get("/api/files/:id/download", { preHandler: readAccess }, async (request, reply) => {
    const user = request.userContext!;
    const fileId = (request.params as { id: string }).id;
    let file;
    try {
      file = readWorkspaceFile(sqlite, user.workspaceId, fileId);
    } catch (error) {
      return reply.code(500).send({ error: error instanceof Error ? error.message : "Stored file could not be read." });
    }
    if (!file) return reply.code(404).send({ error: "File not found." });
    return reply
      .type(String(file.metadata.mimeType))
      .header("content-disposition", `attachment; filename="${safeFilename(String(file.metadata.originalName))}"`)
      .header("x-content-type-options", "nosniff")
      .send(file.contents);
  });

  app.get("/api/files/:id/preview", { preHandler: readAccess }, async (request, reply) => {
    const user = request.userContext!;
    const fileId = (request.params as { id: string }).id;
    let file;
    try {
      file = readWorkspaceFile(sqlite, user.workspaceId, fileId);
    } catch (error) {
      return reply.code(500).send({ error: error instanceof Error ? error.message : "Stored file could not be read." });
    }
    if (!file) return reply.code(404).send({ error: "File not found." });
    const mimeType = String(file.metadata.mimeType).toLowerCase();
    const previewable = ["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf", "text/plain", "text/csv"].includes(mimeType);
    if (!previewable) return reply.code(415).send({ error: "Preview is not supported for this file type." });
    return reply.type(mimeType).header("content-disposition", "inline").header("x-content-type-options", "nosniff")
      .header("content-security-policy", "sandbox; default-src 'none'").send(file.contents);
  });

  for (const operation of ["rename", "move", "delete"] as const) {
    app.post(`/api/files/:id/${operation}-request`, { preHandler: writeAccess }, async (request, reply) => {
      const user = request.userContext!;
      const fileId = (request.params as { id: string }).id;
      const file = sqlite.prepare("SELECT original_name AS originalName FROM files_meta WHERE id = ? AND workspace_id = ?")
        .get(fileId, user.workspaceId);
      if (!file) return reply.code(404).send({ error: "File not found." });
      let payload: Record<string, unknown> = { action: operation, fileId };
      if (operation === "rename") {
        const parsed = FileRenameRequestSchema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: "Invalid filename.", issues: parsed.error.issues });
        try {
          payload.originalName = requestedFilename(parsed.data.originalName);
        } catch (error) {
          return reply.code(400).send({ error: error instanceof Error ? error.message : "Invalid filename." });
        }
      } else if (operation === "move") {
        const parsed = FileMoveRequestSchema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: "Invalid folder path.", issues: parsed.error.issues });
        try {
          payload.folderPath = normalizedFolderPath(parsed.data.folderPath);
        } catch (error) {
          return reply.code(400).send({ error: error instanceof Error ? error.message : "Invalid folder path." });
        }
      }
      const approvalId = id();
      const now = Date.now();
      const title = operation === "delete" ? `Delete file: ${String(file.originalName)}` : `${operation === "move" ? "Move" : "Rename"} file: ${String(file.originalName)}`;
      sqlite.transaction(() => {
        sqlite.prepare(`
          INSERT INTO approvals (id, workspace_id, type, title, description, payload, status, requested_by, created_at)
          VALUES (?, ?, 'file_task', ?, ?, ?, 'pending', ?, ?)
        `).run(approvalId, user.workspaceId, title, "This file operation will run only after an Owner or Member approves it.",
          JSON.stringify(payload), user.id, now);
        writeAudit(sqlite, user.workspaceId, user.id, "approval.request", "approval", approvalId);
        writeAudit(sqlite, user.workspaceId, user.id, `file.${operation}_request`, "file", fileId);
      })();
      return reply.code(201).send({ approvalId, status: "pending" });
    });
  }

  app.get("/api/backups", { preHandler: readAccess }, async (request) => {
    const user = request.userContext!;
    return sqlite.prepare(`
      SELECT id, checksum, size, created_at AS createdAt
      FROM backups WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 100
    `).all(user.workspaceId);
  });

  app.post("/api/backups", { preHandler: writeAccess }, async (request, reply) => {
    const key = backupKey();
    if (!key) return unconfigured(reply);
    const user = request.userContext!;
    const backupId = id();
    const snapshot = captureSnapshot(sqlite, user.workspaceId);
    const packed = encryptSnapshot(snapshot, key);
    if (packed.length > 128 * 1024 * 1024) return reply.code(413).send({ error: "Workspace backup exceeds the 128 MB limit." });
    const checksum = createHash("sha256").update(packed).digest("hex");
    const storageKey = `${backupId}.orbita`;
    const totalFileBytes = Number(sqlite.prepare("SELECT COALESCE(SUM(size), 0) AS size FROM files_meta WHERE workspace_id = ?")
      .get(user.workspaceId)?.size ?? 0);
    if (totalFileBytes > 96 * 1024 * 1024) {
      return reply.code(413).send({ error: "Workspace files exceed the 96 MB snapshot source limit." });
    }
    const directory = ensureBackupDirectory();
    await writeFile(checkedBackupFile(backupId, storageKey), packed, { flag: "wx", mode: 0o600 });
    try {
      sqlite.prepare(`
        INSERT INTO backups (id, workspace_id, storage_key, checksum, size, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(backupId, user.workspaceId, storageKey, checksum, packed.length, Date.now());
    } catch (error) {
      await unlink(checkedBackupFile(backupId, storageKey));
      throw error;
    }
    audit(sqlite, request, "backup.create", backupId, "backup");
    return reply.code(201).send({ id: backupId, checksum, size: packed.length });
  });

  app.post("/api/backups/:id/verify", { preHandler: readAccess }, async (request, reply) => {
    const key = backupKey();
    if (!key) return unconfigured(reply);
    const user = request.userContext!;
    const backupId = (request.params as { id: string }).id;
    try {
      const backup = sqlite.prepare("SELECT storage_key AS storageKey, checksum FROM backups WHERE id = ? AND workspace_id = ?")
        .get(backupId, user.workspaceId);
      if (!backup) return reply.code(404).send({ error: "Backup not found." });
      const backupPath = checkedBackupFile(backupId, backup.storageKey);
      if (statSync(backupPath).size > 128 * 1024 * 1024) throw new Error("Backup exceeds the 128 MB verification limit.");
      const packed = readFileSync(backupPath);
      const actual = createHash("sha256").update(packed).digest();
      const stored = Buffer.from(String(backup.checksum), "hex");
      if (stored.length !== actual.length || !timingSafeEqual(stored, actual)) {
        throw new Error("Backup checksum verification failed.");
      }
      if (packed.subarray(0, 4).toString() === "OBK1") {
        return { verified: true, legacyDatabaseSnapshot: true, databaseBytes: verifyLegacyDatabaseSnapshot(packed, key) };
      }
      const verified = readVerifiedSnapshot(sqlite, backupId, user.workspaceId, key);
      return { verified: true, workspaceId: verified.snapshot.workspaceId, files: verified.snapshot.files.length, size: packed.length };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Backup verification failed.";
      return reply.code(message.includes("not found") ? 404 : 422).send({ error: message });
    }
  });

  app.post("/api/backups/:id/restore-request", { preHandler: writeAccess }, async (request, reply) => {
    const key = backupKey();
    if (!key) return unconfigured(reply);
    const parsed = BackupRestoreRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Confirm the workspace name to request restore.", issues: parsed.error.issues });
    const user = request.userContext!;
    if (parsed.data.confirmWorkspaceName !== user.workspaceName) {
      return reply.code(400).send({ error: "Workspace confirmation did not match." });
    }
    const backupId = (request.params as { id: string }).id;
    try {
      readVerifiedSnapshot(sqlite, backupId, user.workspaceId, key);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Backup could not be verified.";
      return reply.code(message.includes("not found") ? 404 : 422).send({ error: message });
    }
    const approvalId = id();
    const now = Date.now();
    const payload = JSON.stringify({
      action: "restore_workspace_backup",
      backupId,
      confirmWorkspaceName: parsed.data.confirmWorkspaceName
    });
    sqlite.transaction(() => {
      sqlite.prepare(`
        INSERT INTO approvals (id, workspace_id, type, title, description, payload, status, requested_by, created_at)
        VALUES (?, ?, 'scheduled_action', ?, ?, ?, 'pending', ?, ?)
      `).run(approvalId, user.workspaceId, `Restore workspace snapshot ${backupId.slice(0, 8)}`,
        "Destructively replaces this workspace's records and files with the verified encrypted snapshot. Approval is required.",
        payload, user.id, now);
      writeAudit(sqlite, user.workspaceId, user.id, "approval.request", "approval", approvalId);
      writeAudit(sqlite, user.workspaceId, user.id, "backup.restore_request", "backup", backupId);
    })();
    return reply.code(201).send({ approvalId, status: "pending" });
  });
}
