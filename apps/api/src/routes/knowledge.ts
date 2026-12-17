import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  DocumentSchema,
  DocumentUpdateSchema,
  HighlightSchema,
  ReadingItemSchema,
  ReadingItemUpdateSchema
} from "@orbita/shared";
import type { openDatabase } from "@orbita/db";
import { randomBytes } from "node:crypto";
import { requireRoles } from "../auth.js";

type Sqlite = Awaited<ReturnType<typeof openDatabase>>["sqlite"];

function newId() {
  return randomBytes(16).toString("hex");
}

function invalid(reply: FastifyReply, issues: unknown) {
  return reply.code(400).send({ error: "Invalid request data.", issues });
}

function audit(sqlite: Sqlite, request: FastifyRequest, action: string, entityType: string, entityId: string) {
  const user = request.userContext!;
  sqlite.prepare(`
    INSERT INTO audit_logs (id, workspace_id, actor_id, action, entity_type, entity_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(newId(), user.workspaceId, user.id, action, entityType, entityId, Date.now());
}

function slugify(title: string, id: string) {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return slug || `document-${id.slice(0, 8)}`;
}

export async function registerKnowledgeRoutes(app: FastifyInstance, sqlite: Sqlite) {
  const readAccess = requireRoles(["Owner", "Member", "Client"]);
  const writeAccess = requireRoles(["Owner", "Member"]);

  app.get("/api/documents", { preHandler: readAccess }, async (request) => {
    const user = request.userContext!;
    return sqlite.prepare(`
      SELECT id, title, slug, substr(content, 1, 500) AS contentPreview,
             tags, version, created_at AS createdAt, updated_at AS updatedAt
      FROM documents WHERE workspace_id = ? ORDER BY updated_at DESC LIMIT 500
    `).all(user.workspaceId).map((document) => ({
      ...document,
      tags: JSON.parse(String(document.tags)) as string[]
    }));
  });

  app.get("/api/documents/:id", { preHandler: readAccess }, async (request, reply) => {
    const user = request.userContext!;
    const id = (request.params as { id: string }).id;
    const document = sqlite.prepare(`
      SELECT id, title, slug, content, tags, version, created_at AS createdAt, updated_at AS updatedAt
      FROM documents WHERE id = ? AND workspace_id = ?
    `).get(id, user.workspaceId);
    if (!document) return reply.code(404).send({ error: "Document not found." });
    return { ...document, tags: JSON.parse(String(document.tags)) as string[] };
  });

  app.post("/api/documents", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = DocumentSchema.safeParse(request.body);
    if (!parsed.success) return invalid(reply, parsed.error.issues);
    const user = request.userContext!;
    const id = newId();
    const now = Date.now();
    const slug = slugify(parsed.data.title, id);
    const insert = sqlite.transaction(() => {
      sqlite.prepare(`
        INSERT INTO documents (id, workspace_id, title, slug, content, tags, version, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
      `).run(id, user.workspaceId, parsed.data.title, slug, parsed.data.content, JSON.stringify(parsed.data.tags), user.id, now, now);
      sqlite.prepare(`
        INSERT INTO document_versions (id, workspace_id, document_id, version, content, created_by, created_at)
        VALUES (?, ?, ?, 1, ?, ?, ?)
      `).run(newId(), user.workspaceId, id, parsed.data.content, user.id, now);
    });
    try {
      insert();
    } catch (error) {
      if (error instanceof Error && error.message.includes("UNIQUE constraint failed")) {
        return reply.code(409).send({ error: "A document with this title already exists." });
      }
      throw error;
    }
    audit(sqlite, request, "document.create", "document", id);
    return reply.code(201).send({ id, ...parsed.data, slug, version: 1, createdAt: now, updatedAt: now });
  });

  app.patch("/api/documents/:id", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = DocumentUpdateSchema.safeParse(request.body);
    if (!parsed.success) return invalid(reply, parsed.error.issues);
    const user = request.userContext!;
    const id = (request.params as { id: string }).id;
    const current = sqlite.prepare("SELECT id, title, content, tags, version FROM documents WHERE id = ? AND workspace_id = ?")
      .get(id, user.workspaceId);
    if (!current) return reply.code(404).send({ error: "Document not found." });
    const input = parsed.data;
    const title = input.title ?? String(current.title);
    const content = input.content ?? String(current.content);
    const tags = input.tags === undefined ? String(current.tags) : JSON.stringify(input.tags);
    const version = Number(current.version) + (input.content !== undefined && input.content !== current.content ? 1 : 0);
    const now = Date.now();
    const update = sqlite.transaction(() => {
      sqlite.prepare(`
        UPDATE documents SET title = ?, slug = ?, content = ?, tags = ?, version = ?, updated_at = ?
        WHERE id = ? AND workspace_id = ?
      `).run(title, slugify(title, id), content, tags, version, now, id, user.workspaceId);
      if (version !== Number(current.version)) {
        sqlite.prepare(`
          INSERT INTO document_versions (id, workspace_id, document_id, version, content, created_by, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(newId(), user.workspaceId, id, version, content, user.id, now);
      }
    });
    try {
      update();
    } catch (error) {
      if (error instanceof Error && error.message.includes("UNIQUE constraint failed")) {
        return reply.code(409).send({ error: "A document with this title already exists." });
      }
      throw error;
    }
    audit(sqlite, request, "document.update", "document", id);
    return sqlite.prepare(`
      SELECT id, title, slug, content, tags, version, created_at AS createdAt, updated_at AS updatedAt
      FROM documents WHERE id = ? AND workspace_id = ?
    `).get(id, user.workspaceId);
  });

  app.get("/api/documents/:id/versions", { preHandler: readAccess }, async (request, reply) => {
    const user = request.userContext!;
    const id = (request.params as { id: string }).id;
    const document = sqlite.prepare("SELECT 1 FROM documents WHERE id = ? AND workspace_id = ?").get(id, user.workspaceId);
    if (!document) return reply.code(404).send({ error: "Document not found." });
    return sqlite.prepare(`
      SELECT version, content, created_at AS createdAt
      FROM document_versions WHERE document_id = ? AND workspace_id = ? ORDER BY version DESC
    `).all(id, user.workspaceId);
  });

  app.get("/api/reading", { preHandler: readAccess }, async (request) => {
    const user = request.userContext!;
    return sqlite.prepare(`
      SELECT id, kind, title, source_url AS sourceUrl, progress, status,
             created_at AS createdAt, updated_at AS updatedAt
      FROM reading_items WHERE workspace_id = ? ORDER BY updated_at DESC LIMIT 500
    `).all(user.workspaceId);
  });

  app.post("/api/reading", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = ReadingItemSchema.safeParse(request.body);
    if (!parsed.success) return invalid(reply, parsed.error.issues);
    const user = request.userContext!;
    const id = newId();
    const now = Date.now();
    sqlite.prepare(`
      INSERT INTO reading_items (id, workspace_id, kind, title, source_url, progress, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, user.workspaceId, parsed.data.kind, parsed.data.title, parsed.data.sourceUrl,
      parsed.data.progress, parsed.data.status, now, now);
    audit(sqlite, request, "reading.create", "reading_item", id);
    return reply.code(201).send({ id, ...parsed.data, createdAt: now, updatedAt: now });
  });

  app.patch("/api/reading/:id", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = ReadingItemUpdateSchema.safeParse(request.body);
    if (!parsed.success) return invalid(reply, parsed.error.issues);
    const user = request.userContext!;
    const id = (request.params as { id: string }).id;
    const current = sqlite.prepare("SELECT id FROM reading_items WHERE id = ? AND workspace_id = ?").get(id, user.workspaceId);
    if (!current) return reply.code(404).send({ error: "Reading item not found." });
    const fields = Object.entries(parsed.data).filter(([key]) => ["kind", "title", "sourceUrl", "progress", "status"].includes(key));
    if (fields.length) {
      const columns: Record<string, string> = { kind: "kind", title: "title", sourceUrl: "source_url", progress: "progress", status: "status" };
      sqlite.prepare(`UPDATE reading_items SET ${fields.map(([key]) => `${columns[key]} = ?`).join(", ")}, updated_at = ? WHERE id = ? AND workspace_id = ?`)
        .run(...fields.map(([, value]) => value ?? null), Date.now(), id, user.workspaceId);
      audit(sqlite, request, "reading.update", "reading_item", id);
    }
    return sqlite.prepare(`
      SELECT id, kind, title, source_url AS sourceUrl, progress, status,
             created_at AS createdAt, updated_at AS updatedAt
      FROM reading_items WHERE id = ? AND workspace_id = ?
    `).get(id, user.workspaceId);
  });

  app.get("/api/highlights", { preHandler: readAccess }, async (request) => {
    const user = request.userContext!;
    return sqlite.prepare(`
      SELECT h.id, h.reading_item_id AS readingItemId, r.title AS readingTitle,
             h.quote, h.note, h.location, h.created_at AS createdAt
      FROM highlights h JOIN reading_items r ON r.id = h.reading_item_id
      WHERE h.workspace_id = ? ORDER BY h.created_at DESC LIMIT 500
    `).all(user.workspaceId);
  });

  app.post("/api/highlights", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = HighlightSchema.safeParse(request.body);
    if (!parsed.success) return invalid(reply, parsed.error.issues);
    const user = request.userContext!;
    const item = sqlite.prepare("SELECT id FROM reading_items WHERE id = ? AND workspace_id = ?")
      .get(parsed.data.readingItemId, user.workspaceId);
    if (!item) return reply.code(404).send({ error: "Reading item not found." });
    const id = newId();
    const now = Date.now();
    sqlite.prepare(`
      INSERT INTO highlights (id, workspace_id, reading_item_id, quote, note, location, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, user.workspaceId, parsed.data.readingItemId, parsed.data.quote, parsed.data.note, parsed.data.location, now);
    audit(sqlite, request, "highlight.create", "highlight", id);
    return reply.code(201).send({ id, ...parsed.data, createdAt: now });
  });

  app.get("/api/brag", { preHandler: readAccess }, async (request) => {
    const user = request.userContext!;
    return sqlite.prepare("SELECT id, week_start AS weekStart, markdown, updated_at AS updatedAt FROM brag_entries WHERE workspace_id = ? ORDER BY week_start DESC LIMIT 1")
      .get(user.workspaceId) ?? null;
  });

  app.get("/api/brag/export", { preHandler: readAccess }, async (request, reply) => {
    const user = request.userContext!;
    const format = (request.query as { format?: string }).format ?? "markdown";
    if (format !== "markdown" && format !== "html") {
      return reply.code(400).send({ error: "format must be markdown or html." });
    }
    const entry = sqlite.prepare("SELECT week_start AS weekStart, markdown FROM brag_entries WHERE workspace_id = ? ORDER BY week_start DESC LIMIT 1")
      .get(user.workspaceId);
    if (!entry) return reply.code(404).send({ error: "Generate a weekly report before exporting it." });
    const markdown = String(entry.markdown);
    if (format === "markdown") {
      return reply.type("text/markdown; charset=utf-8")
        .header("content-disposition", `attachment; filename="orbita-weekly-${entry.weekStart}.md"`)
        .send(markdown);
    }
    const escaped = markdown.replace(/[&<>"']/g, (character) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[character]!);
    return reply.type("text/html; charset=utf-8")
      .header("content-disposition", `attachment; filename="orbita-weekly-${entry.weekStart}.html"`)
      .send(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Weekly progress report</title><body><pre>${escaped}</pre></body></html>`);
  });

  app.post("/api/brag/generate", { preHandler: writeAccess }, async (request, reply) => {
    const user = request.userContext!;
    const now = Date.now();
    const cutoff = now - 7 * 24 * 60 * 60 * 1000;
    const weekStart = new Date(now);
    weekStart.setUTCDate(weekStart.getUTCDate() - ((weekStart.getUTCDay() + 6) % 7));
    const startLabel = weekStart.toISOString().slice(0, 10);
    const completedTasks = sqlite.prepare(`
      SELECT title FROM tasks WHERE workspace_id = ? AND status = 'done' AND updated_at >= ? ORDER BY updated_at DESC
    `).all(user.workspaceId, cutoff).map((row) => String(row.title));
    const resolvedTickets = sqlite.prepare(`
      SELECT subject FROM tickets WHERE workspace_id = ? AND status = 'resolved' AND updated_at >= ? ORDER BY updated_at DESC
    `).all(user.workspaceId, cutoff).map((row) => String(row.subject));
    const milestones = sqlite.prepare(`
      SELECT title FROM milestones WHERE workspace_id = ? AND achieved_at >= ? ORDER BY achieved_at DESC
    `).all(user.workspaceId, cutoff).map((row) => String(row.title));
    const sections = [
      `# Weekly progress · week of ${startLabel}`,
      "## Completed tasks",
      ...(completedTasks.length ? completedTasks.map((title) => `- ${title}`) : ["- No completed tasks recorded."]),
      "",
      "## Resolved support tickets",
      ...(resolvedTickets.length ? resolvedTickets.map((subject) => `- ${subject}`) : ["- No resolved tickets recorded."]),
      "",
      "## Milestones",
      ...(milestones.length ? milestones.map((title) => `- ${title}`) : ["- No milestones recorded."])
    ];
    const markdown = sections.join("\n");
    const existing = sqlite.prepare("SELECT id FROM brag_entries WHERE workspace_id = ? AND week_start = ?")
      .get(user.workspaceId, startLabel);
    const id = existing ? String(existing.id) : newId();
    sqlite.prepare(`
      INSERT INTO brag_entries (id, workspace_id, week_start, markdown, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(workspace_id, week_start) DO UPDATE SET markdown = excluded.markdown, updated_at = excluded.updated_at
    `).run(id, user.workspaceId, startLabel, markdown, now);
    audit(sqlite, request, "brag.generate", "brag_entry", id);
    return reply.code(200).send({ id, weekStart: startLabel, markdown, updatedAt: now });
  });
}
