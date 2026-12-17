import { integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull(),
  displayName: text("display_name").notNull(),
  passwordHash: text("password_hash").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull()
}, (table) => [uniqueIndex("users_email_unique").on(table.email)]);

export const workspaces = sqliteTable("workspaces", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull()
});

export const memberships = sqliteTable("memberships", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  role: text("role", { enum: ["Owner", "Member", "Client"] }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull()
}, (table) => [uniqueIndex("memberships_user_workspace_unique").on(table.userId, table.workspaceId)]);

export const sessions = sqliteTable("sessions", {
  tokenHash: text("token_hash").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull()
});

export const auditLogs = sqliteTable("audit_logs", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  actorId: text("actor_id").references(() => users.id, { onDelete: "set null" }),
  action: text("action").notNull(),
  entityType: text("entity_type"),
  entityId: text("entity_id"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull()
});

export const settings = sqliteTable("settings", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  key: text("key").notNull(),
  value: text("value").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
}, (table) => [uniqueIndex("settings_workspace_key_unique").on(table.workspaceId, table.key)]);

export const agents = sqliteTable("agents", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  role: text("role").notNull(),
  model: text("model").notNull().default(""),
  allowedTools: text("allowed_tools").notNull().default("[]"),
  skillFiles: text("skill_files").notNull().default("[]"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
}, (table) => [uniqueIndex("agents_workspace_name_unique").on(table.workspaceId, table.name)]);

export const agentMemories = sqliteTable("agent_memories", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  scope: text("scope", { enum: ["workspace", "project", "agent"] }).notNull(),
  scopeId: text("scope_id").notNull().default(""),
  title: text("title").notNull(),
  content: text("content").notNull(),
  tags: text("tags").notNull().default("[]"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
});

export const approvals = sqliteTable("approvals", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  type: text("type", { enum: ["email_draft", "ticket_reply", "scheduled_action", "file_task"] }).notNull(),
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  payload: text("payload").notNull().default(""),
  status: text("status", { enum: ["pending", "approved", "rejected"] }).notNull().default("pending"),
  requestedBy: text("requested_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  reviewedAt: integer("reviewed_at", { mode: "timestamp" })
});

export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  status: text("status", { enum: ["active", "on_hold", "complete"] }).notNull().default("active"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
});

export const tasks = sqliteTable("tasks", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  status: text("status", { enum: ["todo", "doing", "done"] }).notNull().default("todo"),
  priority: text("priority", { enum: ["low", "normal", "high", "urgent"] }).notNull().default("normal"),
  assignee: text("assignee").notNull().default(""),
  dueAt: text("due_at"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
});

export const leads = sqliteTable("leads", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  email: text("email"),
  company: text("company").notNull().default(""),
  source: text("source", { enum: ["manual", "csv", "manual_url"] }).notNull(),
  sourceDetail: text("source_detail").notNull(),
  score: integer("score").notNull().default(0),
  status: text("status", { enum: ["new", "reviewed", "qualified", "suppressed"] }).notNull().default("new"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull()
});

export const tickets = sqliteTable("tickets", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  subject: text("subject").notNull(),
  requester: text("requester").notNull(),
  body: text("body").notNull(),
  status: text("status", { enum: ["open", "pending", "resolved"] }).notNull().default("open"),
  slaDueAt: integer("sla_due_at", { mode: "timestamp" }),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
});

export const suppressionList = sqliteTable("suppression_list", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  reason: text("reason").notNull().default(""),
  source: text("source").notNull().default("manual"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull()
}, (table) => [uniqueIndex("suppression_workspace_email_unique").on(table.workspaceId, table.email)]);

export const outreachDrafts = sqliteTable("outreach_drafts", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  leadId: text("lead_id").references(() => leads.id, { onDelete: "set null" }),
  approvalId: text("approval_id").notNull().references(() => approvals.id, { onDelete: "cascade" }),
  recipient: text("recipient").notNull(),
  subject: text("subject").notNull(),
  body: text("body").notNull(),
  status: text("status", { enum: ["pending", "approved", "rejected"] }).notNull().default("pending"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
});

export const ticketReplyDrafts = sqliteTable("ticket_reply_drafts", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  ticketId: text("ticket_id").notNull().references(() => tickets.id, { onDelete: "cascade" }),
  approvalId: text("approval_id").notNull().references(() => approvals.id, { onDelete: "cascade" }),
  body: text("body").notNull(),
  status: text("status", { enum: ["pending", "approved", "rejected"] }).notNull().default("pending"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
});

export const cannedReplies = sqliteTable("canned_replies", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  body: text("body").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
}, (table) => [uniqueIndex("canned_replies_workspace_title_unique").on(table.workspaceId, table.title)]);

export const milestones = sqliteTable("milestones", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  achievedAt: integer("achieved_at", { mode: "timestamp" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull()
});

export const leadAudits = sqliteTable("lead_audits", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  leadId: text("lead_id").notNull().references(() => leads.id, { onDelete: "cascade" }),
  url: text("url").notNull(),
  resultJson: text("result_json").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull()
});

export const documents = sqliteTable("documents", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  slug: text("slug").notNull(),
  content: text("content").notNull().default(""),
  tags: text("tags").notNull().default("[]"),
  version: integer("version").notNull().default(1),
  createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
});

export const documentVersions = sqliteTable("document_versions", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  documentId: text("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  content: text("content").notNull(),
  createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull()
});

export const readingItems = sqliteTable("reading_items", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: ["pdf", "epub", "article"] }).notNull(),
  title: text("title").notNull(),
  sourceUrl: text("source_url").notNull().default(""),
  progress: integer("progress").notNull().default(0),
  status: text("status", { enum: ["unread", "reading", "finished"] }).notNull().default("unread"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
});

export const highlights = sqliteTable("highlights", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  readingItemId: text("reading_item_id").notNull().references(() => readingItems.id, { onDelete: "cascade" }),
  quote: text("quote").notNull(),
  note: text("note").notNull().default(""),
  location: text("location").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull()
});

export const bragEntries = sqliteTable("brag_entries", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  weekStart: text("week_start").notNull(),
  markdown: text("markdown").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
});

export const filesMeta = sqliteTable("files_meta", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  originalName: text("original_name").notNull(),
  storageKey: text("storage_key").notNull(),
  mimeType: text("mime_type").notNull(),
  size: integer("size").notNull(),
  folderPath: text("folder_path").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull()
});

export const backups = sqliteTable("backups", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  storageKey: text("storage_key").notNull(),
  checksum: text("checksum").notNull(),
  size: integer("size").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull()
});

export const apiCollections = sqliteTable("api_collections", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
});

export const apiEnvironments = sqliteTable("api_environments", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
}, (table) => [uniqueIndex("api_environments_workspace_name_unique").on(table.workspaceId, table.name)]);

export const apiEnvironmentVariables = sqliteTable("api_environment_variables", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  environmentId: text("environment_id").notNull().references(() => apiEnvironments.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  value: text("value").notNull(),
  isSecret: integer("is_secret", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
}, (table) => [uniqueIndex("api_environment_variables_environment_name_unique").on(table.environmentId, table.name)]);

export const apiSavedRequests = sqliteTable("api_saved_requests", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  collectionId: text("collection_id").references(() => apiCollections.id, { onDelete: "set null" }),
  environmentId: text("environment_id").references(() => apiEnvironments.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  method: text("method").notNull(),
  url: text("url").notNull(),
  headersJson: text("headers_json").notNull().default("{}"),
  paramsJson: text("params_json").notNull().default("{}"),
  body: text("body").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
});

export const codeSnippets = sqliteTable("code_snippets", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  language: text("language").notNull(),
  code: text("code").notNull(),
  tagsJson: text("tags_json").notNull().default("[]"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
});

export const monitoredEndpoints = sqliteTable("monitored_endpoints", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  url: text("url").notNull(),
  allowLocal: integer("allow_local", { mode: "boolean" }).notNull().default(false),
  lastStatus: integer("last_status"),
  lastLatencyMs: integer("last_latency_ms"),
  lastCheckedAt: integer("last_checked_at", { mode: "timestamp" }),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
});

export const endpointChecks = sqliteTable("endpoint_checks", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  endpointId: text("endpoint_id").notNull().references(() => monitoredEndpoints.id, { onDelete: "cascade" }),
  statusCode: integer("status_code"),
  latencyMs: integer("latency_ms").notNull(),
  ok: integer("ok", { mode: "boolean" }).notNull(),
  error: text("error").notNull().default(""),
  checkedAt: integer("checked_at", { mode: "timestamp" }).notNull()
});

export const notificationApps = sqliteTable("notification_apps", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull(),
  webhookUrl: text("webhook_url").notNull().default(""),
  webhookEnabled: integer("webhook_enabled", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
}, (table) => [uniqueIndex("notification_apps_token_hash_unique").on(table.tokenHash)]);

export const notifications = sqliteTable("notifications", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  appId: text("app_id").notNull().references(() => notificationApps.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  message: text("message").notNull(),
  priority: integer("priority").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull()
});

export const notificationDeliveries = sqliteTable("notification_deliveries", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  notificationId: text("notification_id").notNull().references(() => notifications.id, { onDelete: "cascade" }),
  status: text("status").notNull(),
  statusCode: integer("status_code"),
  latencyMs: integer("latency_ms"),
  error: text("error").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull()
});

export const mediaItems = sqliteTable("media_items", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  fileId: text("file_id").notNull().references(() => filesMeta.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  altText: text("alt_text").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
}, (table) => [uniqueIndex("media_items_workspace_file_unique").on(table.workspaceId, table.fileId)]);

export const showcases = sqliteTable("showcases", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  sourceType: text("source_type").notNull(),
  sourceId: text("source_id").notNull(),
  format: text("format").notNull(),
  title: text("title").notNull(),
  content: text("content").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull()
});

export const phishingScans = sqliteTable("phishing_scans", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  submittedText: text("submitted_text").notNull(),
  riskScore: integer("risk_score").notNull(),
  explanationsJson: text("explanations_json").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull()
});

export const blockRules = sqliteTable("block_rules", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  value: text("value").notNull(),
  reason: text("reason").notNull().default(""),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
}, (table) => [uniqueIndex("block_rules_workspace_kind_value_unique").on(table.workspaceId, table.kind, table.value)]);

export const devices = sqliteTable("devices", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  endpoint: text("endpoint").notNull(),
  allowLocal: integer("allow_local", { mode: "boolean" }).notNull().default(false),
  status: text("status").notNull().default("unknown"),
  lastSeenAt: integer("last_seen_at", { mode: "timestamp" }),
  lastStatusCode: integer("last_status_code"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
});

export const deviceChecks = sqliteTable("device_checks", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  deviceId: text("device_id").notNull().references(() => devices.id, { onDelete: "cascade" }),
  statusCode: integer("status_code"),
  latencyMs: integer("latency_ms").notNull(),
  ok: integer("ok", { mode: "boolean" }).notNull(),
  error: text("error").notNull().default(""),
  checkedAt: integer("checked_at", { mode: "timestamp" }).notNull()
});
