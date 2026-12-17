import type { FastifyInstance } from "fastify";
import { randomBytes } from "node:crypto";
import { BlockRuleSchema, PhishingScanSchema } from "@orbita/shared";
import type { openDatabase } from "@orbita/db";
import { requireRoles, type UserContext } from "../auth.js";
import { analyzePhishingText, exportBlockRules, validateBlockRule } from "../services/phase4.js";
import { requestPhase4Deletion } from "../services/phase4-approval.js";

type Sqlite = Awaited<ReturnType<typeof openDatabase>>["sqlite"];
const readAccess = requireRoles(["Owner", "Member", "Client"]);
const writeAccess = requireRoles(["Owner", "Member"]);
const id = () => randomBytes(16).toString("hex");

function audit(sqlite: Sqlite, user: UserContext, action: string, type: string, entityId: string) {
  sqlite.prepare(`INSERT INTO audit_logs (id, workspace_id, actor_id, action, entity_type, entity_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id(), user.workspaceId, user.id, action, type, entityId, Date.now());
}

function toRule(input: { kind: "ip" | "user_agent"; value: string; reason: string; enabled: boolean }) {
  return { ...input, value: validateBlockRule(input.kind, input.value) };
}

export async function registerSecurityRoutes(app: FastifyInstance, sqlite: Sqlite) {
  app.post("/api/security/phishing-scans", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = PhishingScanSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Provide text or URLs to inspect.", issues: parsed.error.issues });
    const user = request.userContext!;
    const result = analyzePhishingText(parsed.data.text);
    const scanId = id();
    const createdAt = Date.now();
    sqlite.prepare(`INSERT INTO phishing_scans (id, workspace_id, submitted_text, risk_score, explanations_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(scanId, user.workspaceId, parsed.data.text, result.riskScore, JSON.stringify(result.explanations), createdAt);
    audit(sqlite, user, "security.phishing_scan", "phishing_scan", scanId);
    return reply.code(201).send({ id: scanId, ...result, createdAt });
  });

  app.get("/api/security/phishing-scans", { preHandler: readAccess }, async (request) => {
    return sqlite.prepare(`SELECT id, submitted_text AS text, risk_score AS riskScore, explanations_json AS explanations, created_at AS createdAt
      FROM phishing_scans WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 100`).all(request.userContext!.workspaceId)
      .map((row) => ({ ...row, explanations: JSON.parse(String(row.explanations)) }));
  });

  app.get("/api/security/block-rules", { preHandler: readAccess }, async (request) => {
    return sqlite.prepare("SELECT id, kind, value, reason, enabled, created_at AS createdAt, updated_at AS updatedAt FROM block_rules WHERE workspace_id = ? ORDER BY created_at DESC")
      .all(request.userContext!.workspaceId);
  });

  app.post("/api/security/block-rules", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = BlockRuleSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid defensive block rule.", issues: parsed.error.issues });
    let rule;
    try {
      rule = toRule(parsed.data);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Invalid block rule." });
    }
    const user = request.userContext!;
    const now = Date.now();
    const ruleId = id();
    try {
      sqlite.prepare("INSERT INTO block_rules (id, workspace_id, kind, value, reason, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(ruleId, user.workspaceId, rule.kind, rule.value, rule.reason, rule.enabled ? 1 : 0, now, now);
    } catch (error) {
      if (error instanceof Error && error.message.includes("UNIQUE constraint failed")) {
        return reply.code(409).send({ error: "This defensive rule already exists." });
      }
      throw error;
    }
    audit(sqlite, user, "security.block_rule.create", "block_rule", ruleId);
    return reply.code(201).send({ id: ruleId, ...rule, createdAt: now, updatedAt: now });
  });

  app.patch("/api/security/block-rules/:id", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = BlockRuleSchema.partial().safeParse(request.body);
    if (!parsed.success || !Object.keys(parsed.data ?? {}).length) return reply.code(400).send({ error: "Invalid block rule update." });
    const user = request.userContext!;
    const ruleId = (request.params as { id: string }).id;
    const current = sqlite.prepare("SELECT kind, value, reason, enabled FROM block_rules WHERE id = ? AND workspace_id = ?")
      .get(ruleId, user.workspaceId) as { kind: "ip" | "user_agent"; value: string; reason: string; enabled: number } | undefined;
    if (!current) return reply.code(404).send({ error: "Block rule not found." });
    const merged = { kind: parsed.data.kind ?? current.kind, value: parsed.data.value ?? current.value,
      reason: parsed.data.reason ?? current.reason, enabled: parsed.data.enabled ?? Boolean(current.enabled) };
    let rule;
    try {
      rule = toRule(merged);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Invalid block rule." });
    }
    try {
      sqlite.prepare("UPDATE block_rules SET kind = ?, value = ?, reason = ?, enabled = ?, updated_at = ? WHERE id = ? AND workspace_id = ?")
        .run(rule.kind, rule.value, rule.reason, rule.enabled ? 1 : 0, Date.now(), ruleId, user.workspaceId);
    } catch (error) {
      if (error instanceof Error && error.message.includes("UNIQUE constraint failed")) {
        return reply.code(409).send({ error: "This defensive rule already exists." });
      }
      throw error;
    }
    audit(sqlite, user, "security.block_rule.update", "block_rule", ruleId);
    return { id: ruleId, ...rule };
  });

  app.delete("/api/security/block-rules/:id", { preHandler: writeAccess }, async (request, reply) => {
    const user = request.userContext!;
    const ruleId = (request.params as { id: string }).id;
    const queued = requestPhase4Deletion(sqlite, user, "block-rule", ruleId);
    if (!queued) return reply.code(404).send({ error: "Block rule not found." });
    return reply.code(202).send(queued);
  });

  app.get("/api/security/block-rules/export", { preHandler: readAccess }, async (request, reply) => {
    const user = request.userContext!;
    const rules = sqlite.prepare("SELECT kind, value, enabled FROM block_rules WHERE workspace_id = ? ORDER BY created_at")
      .all(user.workspaceId).map((rule) => ({
        kind: String(rule.kind) as "ip" | "user_agent", value: String(rule.value), enabled: Boolean(rule.enabled)
      }));
    try {
      return exportBlockRules(rules);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not render block rules." });
    }
  });
}
