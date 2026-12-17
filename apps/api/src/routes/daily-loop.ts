import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  AgentSchema,
  ApprovalEditSchema,
  ApprovalSchema,
  LeadSchema,
  MemorySchema,
  ProjectSchema,
  TaskSchema,
  TaskUpdateSchema,
  TicketSchema,
  TicketUpdateSchema,
  WorkflowSchema,
  type UserRole
} from "@orbita/shared";
import { randomBytes } from "node:crypto";
import type { openDatabase } from "@orbita/db";
import { buildAgentSystemPrompt, listSkills, loadSkill } from "@orbita/ai";
import { requireRoles } from "../auth.js";
import { executeBackupRestore, executeFileApproval } from "./vault.js";
import { executeNotificationWebhookApproval } from "./notifications.js";
import { executePhase4Deletion } from "../services/phase4-approval.js";

type Sqlite = Awaited<ReturnType<typeof openDatabase>>["sqlite"];

function workspace(request: FastifyRequest) {
  return request.userContext;
}

function newId() {
  return randomBytes(16).toString("hex");
}

function recordAudit(sqlite: Sqlite, workspaceId: string, actorId: string, action: string, entityType: string, entityId: string) {
  sqlite.prepare(`
    INSERT INTO audit_logs (id, workspace_id, actor_id, action, entity_type, entity_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(newId(), workspaceId, actorId, action, entityType, entityId, Date.now());
}

function respondInvalid(reply: FastifyReply, error: { issues: unknown }) {
  return reply.code(400).send({ error: "Invalid request data.", issues: error.issues });
}

export async function registerDailyLoopRoutes(app: FastifyInstance, sqlite: Sqlite) {
  const memberOnly = requireRoles(["Owner", "Member"] as const satisfies readonly UserRole[]);
  const anyWorkspaceRole = requireRoles(["Owner", "Member", "Client"] as const satisfies readonly UserRole[]);

  app.get("/api/agents", { preHandler: anyWorkspaceRole }, async (request) => {
    const user = workspace(request)!;
    return sqlite.prepare(`
      SELECT id, name, role, model, allowed_tools AS allowedTools,
             skill_files AS skillFiles, enabled, created_at AS createdAt
      FROM agents WHERE workspace_id = ? ORDER BY created_at ASC
    `).all(user.workspaceId).map((agent) => ({
      ...agent,
      allowedTools: JSON.parse(String(agent.allowedTools)) as string[],
      skillFiles: JSON.parse(String(agent.skillFiles)) as string[],
      enabled: Boolean(agent.enabled)
    }));
  });

  app.post("/api/agents", { preHandler: memberOnly }, async (request, reply) => {
    const parsed = AgentSchema.safeParse(request.body);
    if (!parsed.success) return respondInvalid(reply, parsed.error);
    const availableSkills = await listSkills();
    const unknownSkills = parsed.data.skillFiles.filter((skill) => !availableSkills.includes(skill));
    if (unknownSkills.length) {
      return reply.code(400).send({ error: `Unknown skill file(s): ${unknownSkills.join(", ")}` });
    }
    const user = workspace(request)!;
    const id = newId();
    const now = Date.now();
    const input = parsed.data;
    try {
      sqlite.prepare(`
        INSERT INTO agents (id, workspace_id, name, role, model, allowed_tools, skill_files, enabled, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, user.workspaceId, input.name, input.role, input.model, JSON.stringify(input.allowedTools),
        JSON.stringify(input.skillFiles), input.enabled ? 1 : 0, now, now);
    } catch (error) {
      if (error instanceof Error && error.message.includes("UNIQUE constraint failed")) {
        return reply.code(409).send({ error: "An agent with this name already exists." });
      }
      throw error;
    }
    recordAudit(sqlite, user.workspaceId, user.id, "agent.create", "agent", id);
    return reply.code(201).send({ id, ...input, enabled: input.enabled });
  });

  app.get("/api/skills", { preHandler: anyWorkspaceRole }, async () => ({ skills: await listSkills() }));

  app.get("/api/skills/:name", { preHandler: anyWorkspaceRole }, async (request, reply) => {
    const name = (request.params as { name: string }).name;
    if (!(await listSkills()).includes(name)) return reply.code(404).send({ error: "Skill not found." });
    return { name, content: await loadSkill(name) };
  });

  app.get("/api/agents/:id/runtime-prompt", { preHandler: anyWorkspaceRole }, async (request, reply) => {
    const user = workspace(request)!;
    const id = (request.params as { id: string }).id;
    const agent = sqlite.prepare("SELECT name, role, skill_files AS skillFiles FROM agents WHERE id = ? AND workspace_id = ?")
      .get(id, user.workspaceId);
    if (!agent) return reply.code(404).send({ error: "Agent not found." });
    const skillFiles = JSON.parse(String(agent.skillFiles)) as string[];
    const systemPrompt = await buildAgentSystemPrompt(
      `You are ${String(agent.name)}, an Orbita ${String(agent.role)} agent. Follow workspace policies and never perform external or destructive actions without an approved request.`,
      skillFiles
    );
    return { agentId: id, skillFiles, systemPrompt };
  });

  app.get("/api/memories", { preHandler: anyWorkspaceRole }, async (request) => {
    const user = workspace(request)!;
    const search = typeof request.query === "object" && request.query !== null
      ? String((request.query as Record<string, unknown>).q ?? "").trim()
      : "";
    return sqlite.prepare(`
      SELECT id, scope, scope_id AS scopeId, title, content, tags,
             created_at AS createdAt, updated_at AS updatedAt
      FROM agent_memories
      WHERE workspace_id = ? AND (? = '' OR title LIKE ? OR content LIKE ? OR tags LIKE ?)
      ORDER BY updated_at DESC LIMIT 200
    `).all(user.workspaceId, search, `%${search}%`, `%${search}%`, `%${search}%`)
      .map((memory) => ({ ...memory, tags: JSON.parse(String(memory.tags)) as string[] }));
  });

  app.post("/api/memories", { preHandler: memberOnly }, async (request, reply) => {
    const parsed = MemorySchema.safeParse(request.body);
    if (!parsed.success) return respondInvalid(reply, parsed.error);
    const user = workspace(request)!;
    const id = newId();
    const now = Date.now();
    const input = parsed.data;
    sqlite.prepare(`
      INSERT INTO agent_memories (id, workspace_id, scope, scope_id, title, content, tags, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, user.workspaceId, input.scope, input.scopeId, input.title, input.content,
      JSON.stringify(input.tags), now, now);
    recordAudit(sqlite, user.workspaceId, user.id, "memory.create", "memory", id);
    return reply.code(201).send({ id, ...input });
  });

  app.get("/api/approvals", { preHandler: anyWorkspaceRole }, async (request) => {
    const user = workspace(request)!;
    return sqlite.prepare(`
      SELECT id, type, title, description, payload, status,
             requested_by AS requestedBy, created_at AS createdAt, reviewed_at AS reviewedAt
      FROM approvals WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 200
    `).all(user.workspaceId);
  });

  app.post("/api/approvals", { preHandler: memberOnly }, async (request, reply) => {
    const parsed = ApprovalSchema.safeParse(request.body);
    if (!parsed.success) return respondInvalid(reply, parsed.error);
    const user = workspace(request)!;
    const id = newId();
    const now = Date.now();
    const input = parsed.data;
    sqlite.prepare(`
      INSERT INTO approvals (id, workspace_id, type, title, description, payload, status, requested_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)
    `).run(id, user.workspaceId, input.type, input.title, input.description, input.payload, user.id, now);
    recordAudit(sqlite, user.workspaceId, user.id, "approval.request", "approval", id);
    return reply.code(201).send({ id, ...input, status: "pending", createdAt: now });
  });

  app.patch("/api/approvals/:id", { preHandler: memberOnly }, async (request, reply) => {
    const parsed = ApprovalEditSchema.safeParse(request.body);
    if (!parsed.success) return respondInvalid(reply, parsed.error);
    const user = workspace(request)!;
    const id = (request.params as { id: string }).id;
    const current = sqlite.prepare("SELECT status FROM approvals WHERE id = ? AND workspace_id = ?")
      .get(id, user.workspaceId);
    if (!current) return reply.code(404).send({ error: "Approval not found." });
    if (current.status !== "pending") return reply.code(409).send({ error: "Only pending approvals can be edited." });
    const columns = { title: "title", description: "description", payload: "payload" } as const;
    const fields = Object.entries(parsed.data);
    sqlite.prepare(`UPDATE approvals SET ${fields.map(([key]) => `${columns[key as keyof typeof columns]} = ?`).join(", ")} WHERE id = ? AND workspace_id = ? AND status = 'pending'`)
      .run(...fields.map(([, value]) => value ?? null), id, user.workspaceId);
    if (parsed.data.payload !== undefined) {
      sqlite.prepare("UPDATE outreach_drafts SET body = ?, updated_at = ? WHERE approval_id = ? AND workspace_id = ?")
        .run(parsed.data.payload, Date.now(), id, user.workspaceId);
      sqlite.prepare("UPDATE ticket_reply_drafts SET body = ?, updated_at = ? WHERE approval_id = ? AND workspace_id = ?")
        .run(parsed.data.payload, Date.now(), id, user.workspaceId);
    }
    recordAudit(sqlite, user.workspaceId, user.id, "approval.edit", "approval", id);
    return sqlite.prepare("SELECT id, type, title, description, payload, status FROM approvals WHERE id = ? AND workspace_id = ?")
      .get(id, user.workspaceId);
  });

  app.post("/api/approvals/:id/review", { preHandler: memberOnly }, async (request, reply) => {
    const body = request.body as { decision?: unknown } | null;
    if (body?.decision !== "approve" && body?.decision !== "reject") {
      return reply.code(400).send({ error: "Decision must be approve or reject." });
    }
    const user = workspace(request)!;
    const params = request.params as { id: string };
    const status = body.decision === "approve" ? "approved" : "rejected";
    const approval = sqlite.prepare("SELECT type, payload, status FROM approvals WHERE id = ? AND workspace_id = ?")
      .get(params.id, user.workspaceId);
    if (!approval) return reply.code(404).send({ error: "Approval not found." });
    if (approval.status !== "pending") return reply.code(409).send({ error: "Approval has already been reviewed." });
    if (body.decision === "approve") {
      try {
        const shouldParse = approval.type === "file_task" ||
          (approval.type === "scheduled_action" && String(approval.payload).trimStart().startsWith("{"));
        const payload = shouldParse ? JSON.parse(String(approval.payload)) as Record<string, unknown> : {};
        if (approval.type === "file_task") executeFileApproval(sqlite, user, payload);
        if (approval.type === "scheduled_action" && payload.action === "restore_workspace_backup") {
          executeBackupRestore(sqlite, user, payload);
        }
        if (approval.type === "scheduled_action" && payload.action === "notification_webhook") {
          await executeNotificationWebhookApproval(sqlite, user, payload);
        }
        if (approval.type === "scheduled_action" && payload.action === "delete_phase4_record") {
          executePhase4Deletion(sqlite, user, payload);
        }
      } catch (error) {
        return reply.code(422).send({ error: error instanceof Error ? error.message : "Approved action could not be completed." });
      }
    }
    sqlite.prepare(`
      UPDATE approvals SET status = ?, reviewed_at = ?
      WHERE id = ? AND workspace_id = ? AND status = 'pending'
    `).run(status, Date.now(), params.id, user.workspaceId);
    const changed = Number(sqlite.prepare("SELECT changes() AS count").get()?.count ?? 0);
    if (!changed) {
      const current = sqlite.prepare("SELECT status FROM approvals WHERE id = ? AND workspace_id = ?")
        .get(params.id, user.workspaceId);
      if (!current) return reply.code(404).send({ error: "Approval not found." });
      return reply.code(409).send({ error: "Approval has already been reviewed." });
    }
    sqlite.prepare("UPDATE outreach_drafts SET status = ?, updated_at = ? WHERE approval_id = ? AND workspace_id = ?")
      .run(status === "approved" ? "approved" : "rejected", Date.now(), params.id, user.workspaceId);
    sqlite.prepare("UPDATE ticket_reply_drafts SET status = ?, updated_at = ? WHERE approval_id = ? AND workspace_id = ?")
      .run(status === "approved" ? "approved" : "rejected", Date.now(), params.id, user.workspaceId);
    recordAudit(sqlite, user.workspaceId, user.id, `approval.${body.decision}`, "approval", params.id);
    return { id: params.id, status };
  });

  app.get("/api/workflows", { preHandler: anyWorkspaceRole }, async (request) => {
    const user = workspace(request)!;
    return sqlite.prepare(`
      SELECT id, name, trigger_type AS triggerType, condition_json AS conditionJson,
             action_type AS actionType, enabled, created_at AS createdAt
      FROM workflows WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 200
    `).all(user.workspaceId).map((workflow) => ({
      ...workflow,
      condition: JSON.parse(String(workflow.conditionJson)) as { titleIncludes?: string },
      enabled: Boolean(workflow.enabled)
    }));
  });

  app.post("/api/workflows", { preHandler: memberOnly }, async (request, reply) => {
    const parsed = WorkflowSchema.safeParse(request.body);
    if (!parsed.success) return respondInvalid(reply, parsed.error);
    const user = workspace(request)!;
    const id = newId();
    const now = Date.now();
    const input = parsed.data;
    sqlite.prepare(`
      INSERT INTO workflows (id, workspace_id, name, trigger_type, condition_json, action_type, enabled, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, user.workspaceId, input.name, input.triggerType, JSON.stringify(input.condition),
      input.actionType, input.enabled ? 1 : 0, now);
    recordAudit(sqlite, user.workspaceId, user.id, "workflow.create", "workflow", id);
    return reply.code(201).send({ id, ...input, createdAt: now });
  });

  app.patch("/api/workflows/:id", { preHandler: memberOnly }, async (request, reply) => {
    const body = request.body as { enabled?: unknown } | null;
    if (typeof body?.enabled !== "boolean") {
      return reply.code(400).send({ error: "enabled must be a boolean." });
    }
    const user = workspace(request)!;
    const id = (request.params as { id: string }).id;
    sqlite.prepare("UPDATE workflows SET enabled = ? WHERE id = ? AND workspace_id = ?")
      .run(body.enabled ? 1 : 0, id, user.workspaceId);
    const changes = Number(sqlite.prepare("SELECT changes() AS count").get()?.count ?? 0);
    if (!changes) return reply.code(404).send({ error: "Workflow not found." });
    recordAudit(sqlite, user.workspaceId, user.id, "workflow.toggle", "workflow", id);
    return { id, enabled: body.enabled };
  });

  app.get("/api/projects", { preHandler: anyWorkspaceRole }, async (request) => {
    const user = workspace(request)!;
    return sqlite.prepare(`
      SELECT p.id, p.name, p.description, p.status, p.created_at AS createdAt,
             p.updated_at AS updatedAt, COUNT(t.id) AS taskCount,
             SUM(CASE WHEN t.status = 'done' THEN 1 ELSE 0 END) AS completedTaskCount
      FROM projects p LEFT JOIN tasks t ON t.project_id = p.id AND t.workspace_id = p.workspace_id
      WHERE p.workspace_id = ? GROUP BY p.id ORDER BY p.updated_at DESC
    `).all(user.workspaceId);
  });

  app.post("/api/projects", { preHandler: memberOnly }, async (request, reply) => {
    const parsed = ProjectSchema.safeParse(request.body);
    if (!parsed.success) return respondInvalid(reply, parsed.error);
    const user = workspace(request)!;
    const id = newId();
    const now = Date.now();
    const input = parsed.data;
    sqlite.prepare(`
      INSERT INTO projects (id, workspace_id, name, description, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, user.workspaceId, input.name, input.description, input.status, now, now);
    recordAudit(sqlite, user.workspaceId, user.id, "project.create", "project", id);
    return reply.code(201).send({ id, ...input, createdAt: now, updatedAt: now });
  });

  app.get("/api/tasks", { preHandler: anyWorkspaceRole }, async (request) => {
    const user = workspace(request)!;
    const query = request.query as { projectId?: string };
    const projectId = query?.projectId?.trim() ?? "";
    return sqlite.prepare(`
      SELECT id, project_id AS projectId, title, description, status, priority, assignee,
             due_at AS dueAt, created_at AS createdAt, updated_at AS updatedAt
      FROM tasks WHERE workspace_id = ? AND (? = '' OR project_id = ?)
      ORDER BY CASE status WHEN 'doing' THEN 0 WHEN 'todo' THEN 1 ELSE 2 END, updated_at DESC LIMIT 500
    `).all(user.workspaceId, projectId, projectId);
  });

  app.post("/api/tasks", { preHandler: memberOnly }, async (request, reply) => {
    const parsed = TaskSchema.safeParse(request.body);
    if (!parsed.success) return respondInvalid(reply, parsed.error);
    const user = workspace(request)!;
    const input = parsed.data;
    if (input.projectId && !sqlite.prepare("SELECT 1 FROM projects WHERE id = ? AND workspace_id = ?").get(input.projectId, user.workspaceId)) {
      return reply.code(404).send({ error: "Project not found." });
    }
    const id = newId();
    const now = Date.now();
    sqlite.prepare(`
      INSERT INTO tasks (id, workspace_id, project_id, title, description, status, priority, assignee, due_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, user.workspaceId, input.projectId, input.title, input.description, input.status,
      input.priority, input.assignee, input.dueAt, now, now);
    recordAudit(sqlite, user.workspaceId, user.id, "task.create", "task", id);
    return reply.code(201).send({ id, ...input, createdAt: now, updatedAt: now });
  });

  app.patch("/api/tasks/:id", { preHandler: memberOnly }, async (request, reply) => {
    const parsed = TaskUpdateSchema.safeParse(request.body);
    if (!parsed.success) return respondInvalid(reply, parsed.error);
    const user = workspace(request)!;
    const id = (request.params as { id: string }).id;
    const current = sqlite.prepare("SELECT id, status, title FROM tasks WHERE id = ? AND workspace_id = ?").get(id, user.workspaceId);
    if (!current) return reply.code(404).send({ error: "Task not found." });
    const input = parsed.data;
    if (input.projectId && !sqlite.prepare("SELECT 1 FROM projects WHERE id = ? AND workspace_id = ?").get(input.projectId, user.workspaceId)) {
      return reply.code(404).send({ error: "Project not found." });
    }
    const columns = {
      projectId: "project_id",
      title: "title",
      description: "description",
      status: "status",
      priority: "priority",
      assignee: "assignee",
      dueAt: "due_at"
    } as const;
    const changes = Object.entries(input).filter(([key]) => key in columns);
    if (changes.length) {
      const sets = changes.map(([key]) => `${columns[key as keyof typeof columns]} = ?`);
      sqlite.prepare(`UPDATE tasks SET ${sets.join(", ")}, updated_at = ? WHERE id = ? AND workspace_id = ?`)
        .run(...changes.map(([, value]) => value ?? null), Date.now(), id, user.workspaceId);
      recordAudit(sqlite, user.workspaceId, user.id, "task.update", "task", id);
      if (input.status === "done" && current.status !== "done") {
        runTaskCompletionWorkflows(sqlite, user.workspaceId, user.id, id, String(input.title ?? current.title));
      }
    }
    return sqlite.prepare(`
      SELECT id, project_id AS projectId, title, description, status, priority, assignee,
             due_at AS dueAt, created_at AS createdAt, updated_at AS updatedAt
      FROM tasks WHERE id = ? AND workspace_id = ?
    `).get(id, user.workspaceId);
  });

  app.get("/api/leads", { preHandler: anyWorkspaceRole }, async (request) => {
    const user = workspace(request)!;
    return sqlite.prepare(`
      SELECT id, name, email, company, source, source_detail AS sourceDetail, score, status, created_at AS createdAt
      FROM leads WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 500
    `).all(user.workspaceId);
  });

  app.post("/api/leads", { preHandler: memberOnly }, async (request, reply) => {
    const parsed = LeadSchema.safeParse(request.body);
    if (!parsed.success) return respondInvalid(reply, parsed.error);
    const user = workspace(request)!;
    const id = newId();
    const now = Date.now();
    const input = parsed.data;
    sqlite.prepare(`
      INSERT INTO leads (id, workspace_id, name, email, company, source, source_detail, score, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, user.workspaceId, input.name, input.email, input.company, input.source,
      input.sourceDetail, input.score, input.status, now);
    recordAudit(sqlite, user.workspaceId, user.id, "lead.create", "lead", id);
    return reply.code(201).send({ id, ...input, createdAt: now });
  });

  app.get("/api/tickets", { preHandler: anyWorkspaceRole }, async (request) => {
    const user = workspace(request)!;
    return sqlite.prepare(`
      SELECT id, subject, requester, body, status, sla_due_at AS slaDueAt,
             created_at AS createdAt, updated_at AS updatedAt
      FROM tickets WHERE workspace_id = ? ORDER BY updated_at DESC LIMIT 500
    `).all(user.workspaceId);
  });

  app.post("/api/tickets", { preHandler: memberOnly }, async (request, reply) => {
    const parsed = TicketSchema.safeParse(request.body);
    if (!parsed.success) return respondInvalid(reply, parsed.error);
    const user = workspace(request)!;
    const id = newId();
    const now = Date.now();
    const input = parsed.data;
    const slaDueAt = now + input.slaHours * 60 * 60 * 1000;
    sqlite.prepare(`
      INSERT INTO tickets (id, workspace_id, subject, requester, body, status, sla_due_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, user.workspaceId, input.subject, input.requester, input.body, input.status, slaDueAt, now, now);
    recordAudit(sqlite, user.workspaceId, user.id, "ticket.create", "ticket", id);
    return reply.code(201).send({ id, ...input, slaDueAt, createdAt: now, updatedAt: now });
  });

  app.patch("/api/tickets/:id", { preHandler: memberOnly }, async (request, reply) => {
    const parsed = TicketUpdateSchema.safeParse(request.body);
    if (!parsed.success) return respondInvalid(reply, parsed.error);
    const user = workspace(request)!;
    const id = (request.params as { id: string }).id;
    const ticket = sqlite.prepare("SELECT id FROM tickets WHERE id = ? AND workspace_id = ?").get(id, user.workspaceId);
    if (!ticket) return reply.code(404).send({ error: "Ticket not found." });
    if (parsed.data.status) {
      sqlite.prepare("UPDATE tickets SET status = ?, updated_at = ? WHERE id = ? AND workspace_id = ?")
        .run(parsed.data.status, Date.now(), id, user.workspaceId);
      recordAudit(sqlite, user.workspaceId, user.id, "ticket.status", "ticket", id);
    }
    return sqlite.prepare(`
      SELECT id, subject, requester, body, status, sla_due_at AS slaDueAt,
             created_at AS createdAt, updated_at AS updatedAt
      FROM tickets WHERE id = ? AND workspace_id = ?
    `).get(id, user.workspaceId);
  });
}

function runTaskCompletionWorkflows(sqlite: Sqlite, workspaceId: string, actorId: string, taskId: string, taskTitle: string) {
  const workflows = sqlite.prepare(`
    SELECT id, name, condition_json AS conditionJson
    FROM workflows
    WHERE workspace_id = ? AND trigger_type = 'task_completed' AND action_type = 'create_approval' AND enabled = 1
  `).all(workspaceId);
  for (const workflow of workflows) {
    const condition = WorkflowSchema.shape.condition.parse(JSON.parse(String(workflow.conditionJson)));
    if (condition.titleIncludes && !taskTitle.toLowerCase().includes(condition.titleIncludes.toLowerCase())) continue;
    const approvalId = newId();
    const now = Date.now();
    const title = `${String(workflow.name)}: task completed`;
    sqlite.prepare(`
      INSERT INTO approvals (id, workspace_id, type, title, description, payload, status, requested_by, created_at)
      VALUES (?, ?, 'scheduled_action', ?, ?, ?, 'pending', ?, ?)
    `).run(approvalId, workspaceId, title, "Workflow prepared this proposal for human review.", taskId, actorId, now);
    recordAudit(sqlite, workspaceId, actorId, "workflow.trigger", "workflow", String(workflow.id));
  }
}
