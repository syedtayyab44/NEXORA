import type { FastifyInstance, FastifyReply } from "fastify";
import { parse } from "csv-parse/sync";
import {
  CsvLeadImportSchema,
  CannedReplySchema,
  MilestoneSchema,
  OutreachDraftSchema,
  SuppressionSchema,
  TicketReplyDraftSchema,
  WebsiteAuditSchema
} from "@orbita/shared";
import type { openDatabase } from "@orbita/db";
import { randomBytes } from "node:crypto";
import { requireRoles } from "../auth.js";
import { auditWebsite, validateAuditUrl } from "../services/website-audit.js";

type Sqlite = Awaited<ReturnType<typeof openDatabase>>["sqlite"];

function newId() {
  return randomBytes(16).toString("hex");
}

function invalid(reply: FastifyReply, issues: unknown) {
  return reply.code(400).send({ error: "Invalid request data.", issues });
}

function scoreLead(name: string, email: string, company: string): number {
  const genericDomains = new Set(["gmail.com", "yahoo.com", "outlook.com", "hotmail.com", "icloud.com"]);
  const domain = email.split("@")[1]?.toLowerCase();
  return Math.min(100, (name ? 25 : 0) + (email ? 25 : 0) + (company ? 25 : 0) +
    (domain && !genericDomains.has(domain) ? 25 : 0));
}

function audit(sqlite: Sqlite, workspaceId: string, actorId: string, action: string, entityType: string, entityId: string) {
  sqlite.prepare(`
    INSERT INTO audit_logs (id, workspace_id, actor_id, action, entity_type, entity_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(newId(), workspaceId, actorId, action, entityType, entityId, Date.now());
}

export async function registerCrmRoutes(app: FastifyInstance, sqlite: Sqlite) {
  const readAccess = requireRoles(["Owner", "Member", "Client"]);
  const writeAccess = requireRoles(["Owner", "Member"]);

  app.post("/api/leads/import", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = CsvLeadImportSchema.safeParse(request.body);
    if (!parsed.success) return invalid(reply, parsed.error.issues);
    const user = request.userContext!;
    let rows: Record<string, string>[];
    try {
      rows = parse(parsed.data.csv, {
        bom: true,
        columns: (headers: string[]) => headers.map((header) => header.trim().toLowerCase()),
        skip_empty_lines: true,
        trim: true,
        max_record_size: 16_000,
        relax_column_count: false
      }) as Record<string, string>[];
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "CSV could not be parsed." });
    }
    if (!rows.length) return reply.code(400).send({ error: "CSV must contain at least one lead row." });
    if (rows.length > 500) return reply.code(413).send({ error: "Import is limited to 500 leads at a time." });
    const columns = new Set(Object.keys(rows[0] ?? {}));
    if (!columns.has("name") || [...columns].some((column) => !["name", "email", "company"].includes(column))) {
      return reply.code(400).send({ error: "CSV headers must be name, email, and optionally company." });
    }
    const normalizedRows: Array<{ name: string; email: string; company: string; sourceDetail: string }> = [];
    for (const [index, row] of rows.entries()) {
      const name = row.name?.trim();
      const email = row.email?.trim().toLowerCase() ?? "";
      const company = row.company?.trim() ?? "";
      if (!name || name.length > 160 || company.length > 160 ||
          (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
        return reply.code(400).send({ error: `Invalid lead data on CSV row ${index + 2}.` });
      }
      normalizedRows.push({ name, email, company, sourceDetail: `${parsed.data.sourceDetail} · row ${index + 2}` });
    }
    const now = Date.now();
    const insert = sqlite.prepare(`
      INSERT INTO leads (id, workspace_id, name, email, company, source, source_detail, score, status, created_at)
      VALUES (?, ?, ?, ?, ?, 'csv', ?, ?, ?, ?)
    `);
    const transaction = sqlite.transaction(() => {
      for (const row of normalizedRows) {
        const { name, email, company } = row;
        const suppressed = email && sqlite.prepare("SELECT 1 FROM suppression_list WHERE workspace_id = ? AND email = ?")
          .get(user.workspaceId, email);
        insert.run(newId(), user.workspaceId, name, email || null, company,
          row.sourceDetail, suppressed ? 0 : scoreLead(name, email, company),
          suppressed ? "suppressed" : "new", now);
      }
    });
    transaction();
    audit(sqlite, user.workspaceId, user.id, "lead.import", "lead", parsed.data.sourceDetail);
    return reply.code(201).send({ imported: rows.length, sourceDetail: parsed.data.sourceDetail });
  });

  app.get("/api/suppression", { preHandler: readAccess }, async (request) => {
    const user = request.userContext!;
    return sqlite.prepare(`
      SELECT id, email, reason, source, created_at AS createdAt
      FROM suppression_list WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 1000
    `).all(user.workspaceId);
  });

  app.post("/api/suppression", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = SuppressionSchema.safeParse(request.body);
    if (!parsed.success) return invalid(reply, parsed.error.issues);
    const user = request.userContext!;
    const email = parsed.data.email.toLowerCase();
    const existing = sqlite.prepare("SELECT id FROM suppression_list WHERE workspace_id = ? AND email = ?")
      .get(user.workspaceId, email);
    if (existing) return reply.code(409).send({ error: "This address is already suppressed." });
    const id = newId();
    const now = Date.now();
    sqlite.transaction(() => {
      sqlite.prepare(`
        INSERT INTO suppression_list (id, workspace_id, email, reason, source, created_at)
        VALUES (?, ?, ?, ?, 'manual', ?)
      `).run(id, user.workspaceId, email, parsed.data.reason, now);
      sqlite.prepare("UPDATE leads SET status = 'suppressed', score = 0 WHERE workspace_id = ? AND lower(email) = ?")
        .run(user.workspaceId, email);
    })();
    audit(sqlite, user.workspaceId, user.id, "suppression.add", "suppression", id);
    return reply.code(201).send({ id, email, reason: parsed.data.reason, source: "manual", createdAt: now });
  });

  app.get("/api/outreach-drafts", { preHandler: readAccess }, async (request) => {
    const user = request.userContext!;
    return sqlite.prepare(`
      SELECT id, lead_id AS leadId, approval_id AS approvalId, recipient, subject, body, status,
             created_at AS createdAt, updated_at AS updatedAt
      FROM outreach_drafts WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 200
    `).all(user.workspaceId);
  });

  app.post("/api/outreach-drafts", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = OutreachDraftSchema.safeParse(request.body);
    if (!parsed.success) return invalid(reply, parsed.error.issues);
    const user = request.userContext!;
    const recipient = parsed.data.recipient.toLowerCase();
    if (sqlite.prepare("SELECT 1 FROM suppression_list WHERE workspace_id = ? AND email = ?").get(user.workspaceId, recipient)) {
      return reply.code(409).send({ error: "This recipient is on the workspace suppression list." });
    }
    if (parsed.data.leadId && !sqlite.prepare("SELECT 1 FROM leads WHERE id = ? AND workspace_id = ? AND status != 'suppressed'")
      .get(parsed.data.leadId, user.workspaceId)) {
      return reply.code(404).send({ error: "Active lead not found." });
    }
    const draftId = newId();
    const approvalId = newId();
    const now = Date.now();
    sqlite.transaction(() => {
      sqlite.prepare(`
        INSERT INTO approvals (id, workspace_id, type, title, description, payload, status, requested_by, created_at)
        VALUES (?, ?, 'email_draft', ?, ?, ?, 'pending', ?, ?)
      `).run(approvalId, user.workspaceId, `Outreach: ${parsed.data.subject}`,
        `Draft for ${recipient}. Approval does not send the message.`, parsed.data.body, user.id, now);
      sqlite.prepare(`
        INSERT INTO outreach_drafts (id, workspace_id, lead_id, approval_id, recipient, subject, body, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
      `).run(draftId, user.workspaceId, parsed.data.leadId, approvalId, recipient, parsed.data.subject, parsed.data.body, now, now);
      audit(sqlite, user.workspaceId, user.id, "approval.request", "approval", approvalId);
      audit(sqlite, user.workspaceId, user.id, "outreach.draft", "outreach_draft", draftId);
    })();
    return reply.code(201).send({ id: draftId, approvalId, status: "pending" });
  });

  app.post("/api/leads/:id/website-audit", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = WebsiteAuditSchema.safeParse(request.body);
    if (!parsed.success) return invalid(reply, parsed.error.issues);
    const user = request.userContext!;
    const leadId = (request.params as { id: string }).id;
    if (!sqlite.prepare("SELECT 1 FROM leads WHERE id = ? AND workspace_id = ?").get(leadId, user.workspaceId)) {
      return reply.code(404).send({ error: "Lead not found." });
    }
    let url: URL;
    try {
      url = validateAuditUrl(parsed.data.url);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Website URL is not allowed." });
    }
    let result;
    try {
      result = await auditWebsite(url.toString());
    } catch (error) {
      request.log.warn({ leadId, error }, "Website health audit failed");
      return reply.code(502).send({ error: error instanceof Error ? error.message : "Website audit failed." });
    }
    const id = newId();
    const now = Date.now();
    sqlite.prepare(`
      INSERT INTO lead_audits (id, workspace_id, lead_id, url, result_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(id, user.workspaceId, leadId, result.finalUrl, JSON.stringify(result), now);
    audit(sqlite, user.workspaceId, user.id, "lead.website_audit", "lead_audit", id);
    return { id, ...result, createdAt: now };
  });

  app.get("/api/leads/:id/website-audits", { preHandler: readAccess }, async (request, reply) => {
    const user = request.userContext!;
    const leadId = (request.params as { id: string }).id;
    if (!sqlite.prepare("SELECT 1 FROM leads WHERE id = ? AND workspace_id = ?").get(leadId, user.workspaceId)) {
      return reply.code(404).send({ error: "Lead not found." });
    }
    return sqlite.prepare(`
      SELECT id, url, result_json AS resultJson, created_at AS createdAt
      FROM lead_audits WHERE lead_id = ? AND workspace_id = ? ORDER BY created_at DESC LIMIT 20
    `).all(leadId, user.workspaceId).map((row) => ({
      id: row.id,
      url: row.url,
      createdAt: row.createdAt,
      ...(JSON.parse(String(row.resultJson)) as Record<string, unknown>)
    }));
  });

  app.get("/api/canned-replies", { preHandler: readAccess }, async (request) => {
    const user = request.userContext!;
    return sqlite.prepare(`
      SELECT id, title, body, created_at AS createdAt, updated_at AS updatedAt
      FROM canned_replies WHERE workspace_id = ? ORDER BY title COLLATE NOCASE
    `).all(user.workspaceId);
  });

  app.post("/api/canned-replies", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = CannedReplySchema.safeParse(request.body);
    if (!parsed.success) return invalid(reply, parsed.error.issues);
    const user = request.userContext!;
    const id = newId();
    const now = Date.now();
    try {
      sqlite.prepare(`
        INSERT INTO canned_replies (id, workspace_id, title, body, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(id, user.workspaceId, parsed.data.title, parsed.data.body, now, now);
    } catch (error) {
      if (error instanceof Error && error.message.includes("UNIQUE constraint failed")) {
        return reply.code(409).send({ error: "A canned reply with this title already exists." });
      }
      throw error;
    }
    audit(sqlite, user.workspaceId, user.id, "canned_reply.create", "canned_reply", id);
    return reply.code(201).send({ id, ...parsed.data, createdAt: now, updatedAt: now });
  });

  app.post("/api/tickets/:id/reply-drafts", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = TicketReplyDraftSchema.safeParse(request.body);
    if (!parsed.success) return invalid(reply, parsed.error.issues);
    const user = request.userContext!;
    const ticketId = (request.params as { id: string }).id;
    const ticket = sqlite.prepare("SELECT subject, requester FROM tickets WHERE id = ? AND workspace_id = ?")
      .get(ticketId, user.workspaceId);
    if (!ticket) return reply.code(404).send({ error: "Ticket not found." });
    const draftId = newId();
    const approvalId = newId();
    const now = Date.now();
    sqlite.transaction(() => {
      sqlite.prepare(`
        INSERT INTO approvals (id, workspace_id, type, title, description, payload, status, requested_by, created_at)
        VALUES (?, ?, 'ticket_reply', ?, ?, ?, 'pending', ?, ?)
      `).run(approvalId, user.workspaceId, `Reply: ${ticket.subject}`,
        `Draft reply to ${ticket.requester}. Approval does not send the message.`, parsed.data.body, user.id, now);
      sqlite.prepare(`
        INSERT INTO ticket_reply_drafts (id, workspace_id, ticket_id, approval_id, body, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)
      `).run(draftId, user.workspaceId, ticketId, approvalId, parsed.data.body, now, now);
      audit(sqlite, user.workspaceId, user.id, "approval.request", "approval", approvalId);
      audit(sqlite, user.workspaceId, user.id, "ticket.reply_draft", "ticket_reply_draft", draftId);
    })();
    return reply.code(201).send({ id: draftId, approvalId, status: "pending" });
  });

  app.get("/api/milestones", { preHandler: readAccess }, async (request) => {
    const user = request.userContext!;
    return sqlite.prepare(`
      SELECT id, project_id AS projectId, title, description, achieved_at AS achievedAt, created_at AS createdAt
      FROM milestones WHERE workspace_id = ? ORDER BY achieved_at DESC LIMIT 500
    `).all(user.workspaceId);
  });

  app.post("/api/milestones", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = MilestoneSchema.safeParse(request.body);
    if (!parsed.success) return invalid(reply, parsed.error.issues);
    const user = request.userContext!;
    if (parsed.data.projectId && !sqlite.prepare("SELECT 1 FROM projects WHERE id = ? AND workspace_id = ?")
      .get(parsed.data.projectId, user.workspaceId)) {
      return reply.code(404).send({ error: "Project not found." });
    }
    const id = newId();
    const now = Date.now();
    sqlite.prepare(`
      INSERT INTO milestones (id, workspace_id, project_id, title, description, achieved_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, user.workspaceId, parsed.data.projectId, parsed.data.title, parsed.data.description, parsed.data.achievedAt, now);
    audit(sqlite, user.workspaceId, user.id, "milestone.create", "milestone", id);
    return reply.code(201).send({ id, ...parsed.data, createdAt: now });
  });
}
