import type { FastifyInstance } from "fastify";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { MediaItemSchema, ShowcaseSchema } from "@orbita/shared";
import type { openDatabase } from "@orbita/db";
import { requireRoles, type UserContext } from "../auth.js";
import { resolveWorkspaceFile } from "./vault.js";
import { makeShowcase } from "../services/phase4.js";
import { requestPhase4Deletion } from "../services/phase4-approval.js";

type Sqlite = Awaited<ReturnType<typeof openDatabase>>["sqlite"];
const readAccess = requireRoles(["Owner", "Member", "Client"]);
const writeAccess = requireRoles(["Owner", "Member"]);
const id = () => randomBytes(16).toString("hex");
const mediaTypes = new Set([
  "image/jpeg", "image/png", "image/gif", "image/webp", "image/avif",
  "video/mp4", "video/webm", "video/quicktime",
  "audio/mpeg", "audio/mp4", "audio/wav", "audio/ogg", "audio/webm"
]);

function audit(sqlite: Sqlite, user: UserContext, action: string, type: string, entityId: string) {
  sqlite.prepare(`INSERT INTO audit_logs (id, workspace_id, actor_id, action, entity_type, entity_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id(), user.workspaceId, user.id, action, type, entityId, Date.now());
}

function parseRange(raw: string | undefined, size: number) {
  if (!raw) return undefined;
  const match = /^bytes=(\d*)-(\d*)$/.exec(raw);
  if (!match || (!match[1] && !match[2]) || size <= 0) return null;
  let start: number;
  let end: number;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Number(match[2]) : size - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || start >= size) return null;
    end = Math.min(end, size - 1);
  }
  return { start, end };
}

export async function registerMediaRoutes(app: FastifyInstance, sqlite: Sqlite) {
  app.get("/api/media", { preHandler: readAccess }, async (request) => {
    return sqlite.prepare(`SELECT m.id, m.file_id AS fileId, m.title, m.alt_text AS altText, m.created_at AS createdAt,
      f.original_name AS originalName, f.mime_type AS mimeType, f.size
      FROM media_items m JOIN files_meta f ON f.id = m.file_id
      WHERE m.workspace_id = ? ORDER BY m.created_at DESC`).all(request.userContext!.workspaceId);
  });

  app.post("/api/media", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = MediaItemSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid media item.", issues: parsed.error.issues });
    const user = request.userContext!;
    const file = sqlite.prepare("SELECT mime_type AS mimeType FROM files_meta WHERE id = ? AND workspace_id = ?")
      .get(parsed.data.fileId, user.workspaceId) as { mimeType: string } | undefined;
    if (!file) return reply.code(404).send({ error: "Vault file not found." });
    if (!mediaTypes.has(file.mimeType.toLowerCase())) return reply.code(415).send({ error: "Only supported image, audio, or video files can be added to Media." });
    const now = Date.now();
    const mediaId = id();
    try {
      sqlite.prepare(`INSERT INTO media_items (id, workspace_id, file_id, title, alt_text, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(mediaId, user.workspaceId, parsed.data.fileId, parsed.data.title, parsed.data.altText, now, now);
    } catch (error) {
      if (error instanceof Error && error.message.includes("UNIQUE constraint failed")) {
        return reply.code(409).send({ error: "This Vault file is already in the media library." });
      }
      throw error;
    }
    audit(sqlite, user, "media.create", "media_item", mediaId);
    return reply.code(201).send({ id: mediaId, ...parsed.data, ...file, createdAt: now });
  });

  app.patch("/api/media/:id", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = MediaItemSchema.omit({ fileId: true }).partial().safeParse(request.body);
    if (!parsed.success || !Object.keys(parsed.data ?? {}).length) return reply.code(400).send({ error: "Invalid media update." });
    const user = request.userContext!;
    const mediaId = (request.params as { id: string }).id;
    if (!sqlite.prepare("SELECT 1 FROM media_items WHERE id = ? AND workspace_id = ?").get(mediaId, user.workspaceId)) {
      return reply.code(404).send({ error: "Media item not found." });
    }
    const fields = Object.entries(parsed.data).map(([key, value]) => [key === "altText" ? "alt_text" : key, value] as const);
    sqlite.prepare(`UPDATE media_items SET ${fields.map(([key]) => `${key} = ?`).join(", ")}, updated_at = ? WHERE id = ? AND workspace_id = ?`)
      .run(...fields.map(([, value]) => value), Date.now(), mediaId, user.workspaceId);
    audit(sqlite, user, "media.update", "media_item", mediaId);
    return { id: mediaId, ...parsed.data };
  });

  app.delete("/api/media/:id", { preHandler: writeAccess }, async (request, reply) => {
    const user = request.userContext!;
    const mediaId = (request.params as { id: string }).id;
    const queued = requestPhase4Deletion(sqlite, user, "media-item", mediaId);
    if (!queued) return reply.code(404).send({ error: "Media item not found." });
    return reply.code(202).send(queued);
  });

  app.get("/api/media/:id/stream", { preHandler: readAccess }, async (request, reply) => {
    const user = request.userContext!;
    const mediaId = (request.params as { id: string }).id;
    const item = sqlite.prepare(`SELECT file_id AS fileId, f.mime_type AS mimeType, f.original_name AS originalName
      FROM media_items m JOIN files_meta f ON f.id = m.file_id WHERE m.id = ? AND m.workspace_id = ?`)
      .get(mediaId, user.workspaceId) as { fileId: string; mimeType: string; originalName: string } | undefined;
    if (!item) return reply.code(404).send({ error: "Media item not found." });
    if (!mediaTypes.has(item.mimeType.toLowerCase())) return reply.code(415).send({ error: "Unsupported media type." });
    let file;
    try {
      file = resolveWorkspaceFile(sqlite, user.workspaceId, item.fileId);
    } catch (error) {
      return reply.code(500).send({ error: error instanceof Error ? error.message : "Media file could not be read." });
    }
    if (!file) return reply.code(404).send({ error: "Media file not found." });
    const info = await stat(file.path);
    const rangeHeader = request.headers.range;
    const range = parseRange(rangeHeader, info.size);
    if (rangeHeader && !range) {
      return reply.code(416).header("content-range", `bytes */${info.size}`).send();
    }
    const headers = reply.type(item.mimeType).header("accept-ranges", "bytes")
      .header("x-content-type-options", "nosniff")
      .header("content-security-policy", "sandbox; default-src 'none'; media-src 'self'; img-src 'self'");
    if (range) {
      headers.code(206).header("content-range", `bytes ${range.start}-${range.end}/${info.size}`)
        .header("content-length", String(range.end - range.start + 1));
      return headers.send(createReadStream(file.path, { start: range.start, end: range.end }));
    }
    headers.header("content-length", String(info.size));
    return headers.send(createReadStream(file.path));
  });

  app.get("/api/showcases", { preHandler: readAccess }, async (request) => {
    return sqlite.prepare("SELECT id, source_type AS sourceType, source_id AS sourceId, format, title, created_at AS createdAt FROM showcases WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 100")
      .all(request.userContext!.workspaceId);
  });

  app.post("/api/showcases", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = ShowcaseSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid showcase request.", issues: parsed.error.issues });
    const user = request.userContext!;
    let title: string;
    let description: string;
    if (parsed.data.sourceType === "project") {
      const project = sqlite.prepare("SELECT name, description, status FROM projects WHERE id = ? AND workspace_id = ?")
        .get(parsed.data.sourceId, user.workspaceId) as { name: string; description: string; status: string } | undefined;
      if (!project) return reply.code(404).send({ error: "Project not found." });
      const tasks = sqlite.prepare("SELECT status, COUNT(*) AS count FROM tasks WHERE project_id = ? AND workspace_id = ? GROUP BY status")
        .all(parsed.data.sourceId, user.workspaceId) as Array<{ status: string; count: number }>;
      title = project.name;
      description = `${project.description}\n\nStatus: ${project.status}\n${tasks.map((task) => `${task.status}: ${task.count}`).join("\n")}`;
    } else {
      const brag = sqlite.prepare("SELECT week_start AS weekStart, markdown FROM brag_entries WHERE id = ? AND workspace_id = ?")
        .get(parsed.data.sourceId, user.workspaceId) as { weekStart: string; markdown: string } | undefined;
      if (!brag) return reply.code(404).send({ error: "Weekly brag report not found." });
      title = `Weekly progress · ${brag.weekStart}`;
      description = brag.markdown;
    }
    const content = makeShowcase(title, description, parsed.data.sourceType, parsed.data.format);
    const showcaseId = id();
    const createdAt = Date.now();
    sqlite.prepare(`INSERT INTO showcases (id, workspace_id, source_type, source_id, format, title, content, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(showcaseId, user.workspaceId, parsed.data.sourceType,
      parsed.data.sourceId, parsed.data.format, title, content, createdAt);
    audit(sqlite, user, "showcase.create", "showcase", showcaseId);
    return reply.code(201).send({ id: showcaseId, ...parsed.data, title, content, createdAt });
  });

  app.get("/api/showcases/:id/export", { preHandler: readAccess }, async (request, reply) => {
    const user = request.userContext!;
    const showcaseId = (request.params as { id: string }).id;
    const item = sqlite.prepare("SELECT format, content FROM showcases WHERE id = ? AND workspace_id = ?")
      .get(showcaseId, user.workspaceId) as { format: string; content: string } | undefined;
    if (!item) return reply.code(404).send({ error: "Showcase not found." });
    const contentType = item.format === "html" ? "text/html; charset=utf-8" : "text/markdown; charset=utf-8";
    return reply.type(contentType).header("content-disposition", `attachment; filename="orbita-showcase-${showcaseId}.${item.format === "html" ? "html" : "md"}`)
      .header("x-content-type-options", "nosniff").send(item.content);
  });

  app.delete("/api/showcases/:id", { preHandler: writeAccess }, async (request, reply) => {
    const user = request.userContext!;
    const showcaseId = (request.params as { id: string }).id;
    const queued = requestPhase4Deletion(sqlite, user, "showcase", showcaseId);
    if (!queued) return reply.code(404).send({ error: "Showcase not found." });
    return reply.code(202).send(queued);
  });
}
