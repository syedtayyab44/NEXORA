import { z } from "zod";

export const UserRoleSchema = z.enum(["Owner", "Member", "Client"]);
export type UserRole = z.infer<typeof UserRoleSchema>;

export const RegisterSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(12).max(128),
  displayName: z.string().trim().min(1).max(80),
  workspaceName: z.string().trim().min(1).max(100)
});

export const LoginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(128)
});

export const ProjectSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).default(""),
  status: z.enum(["active", "on_hold", "complete"]).default("active")
});

export const TaskSchema = z.object({
  projectId: z.string().min(1).nullable().default(null),
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(4000).default(""),
  status: z.enum(["todo", "doing", "done"]).default("todo"),
  priority: z.enum(["low", "normal", "high", "urgent"]).default("normal"),
  assignee: z.string().trim().max(120).default(""),
  dueAt: z.string().datetime().nullable().default(null)
});

export const TaskUpdateSchema = TaskSchema.partial();

export const AgentSchema = z.object({
  name: z.string().trim().min(1).max(80),
  role: z.enum(["Research", "Sales", "Support", "Writer", "DevOps"]),
  model: z.string().trim().max(120).default(""),
  allowedTools: z.array(z.string().trim().min(1).max(80)).max(30).default([]),
  skillFiles: z.array(z.string().regex(/^[a-z0-9-]+\.md$/).max(80)).max(20).default([]),
  enabled: z.boolean().default(false)
});

export const MemorySchema = z.object({
  scope: z.enum(["workspace", "project", "agent"]).default("workspace"),
  scopeId: z.string().max(100).default(""),
  title: z.string().trim().min(1).max(160),
  content: z.string().trim().min(1).max(10000),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([])
});

export const ApprovalSchema = z.object({
  type: z.enum(["email_draft", "ticket_reply", "scheduled_action", "file_task"]),
  title: z.string().trim().min(1).max(180),
  description: z.string().trim().max(2000).default(""),
  payload: z.string().max(20000).default("")
});

export const ApprovalEditSchema = z.object({
  title: z.string().trim().min(1).max(180).optional(),
  description: z.string().trim().max(2000).optional(),
  payload: z.string().max(20000).optional()
}).refine((value) => Object.keys(value).length > 0);

export const LeadSchema = z.object({
  name: z.string().trim().min(1).max(160),
  email: z.string().trim().email().max(254).nullable().default(null),
  company: z.string().trim().max(160).default(""),
  source: z.enum(["manual", "csv", "manual_url"]),
  sourceDetail: z.string().trim().min(1).max(500),
  score: z.number().int().min(0).max(100).default(0),
  status: z.enum(["new", "reviewed", "qualified", "suppressed"]).default("new")
});

export const TicketSchema = z.object({
  subject: z.string().trim().min(1).max(200),
  requester: z.string().trim().min(1).max(254),
  body: z.string().trim().min(1).max(10000),
  status: z.enum(["open", "pending", "resolved"]).default("open"),
  slaHours: z.number().int().min(1).max(168).default(24)
});

export const TicketUpdateSchema = z.object({
  status: z.enum(["open", "pending", "resolved"]).optional()
});

export const CsvLeadImportSchema = z.object({
  csv: z.string().min(1).max(2_000_000),
  sourceDetail: z.string().trim().min(1).max(500)
});

export const SuppressionSchema = z.object({
  email: z.string().trim().email().max(254),
  reason: z.string().trim().max(500).default("")
});

export const OutreachDraftSchema = z.object({
  leadId: z.string().min(1).nullable().default(null),
  recipient: z.string().trim().email().max(254),
  subject: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(10000)
});

export const TicketReplyDraftSchema = z.object({
  body: z.string().trim().min(1).max(10000)
});

export const CannedReplySchema = z.object({
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(5000)
});

export const MilestoneSchema = z.object({
  projectId: z.string().min(1).nullable().default(null),
  title: z.string().trim().min(1).max(180),
  description: z.string().trim().max(2000).default(""),
  achievedAt: z.number().int().positive().default(() => Date.now())
});

export const WebsiteAuditSchema = z.object({
  url: z.string().trim().url().max(2048)
});

export const FileRenameRequestSchema = z.object({
  originalName: z.string().trim().min(1).max(180)
});

export const FileMoveRequestSchema = z.object({
  folderPath: z.string().trim().max(500)
});

export const BackupRestoreRequestSchema = z.object({
  confirmWorkspaceName: z.string().trim().min(1).max(100)
});

export const PdfFileSchema = z.object({
  fileId: z.string().regex(/^[a-f0-9]{32}$/)
});

const pdfOutputName = z.string().trim().min(5).max(180).regex(/^[^/\\\x00]+\.pdf$/i);

export const PdfMergeSchema = z.object({
  fileIds: z.array(z.string().regex(/^[a-f0-9]{32}$/)).min(2).max(20),
  outputName: pdfOutputName.default("merged.pdf")
});

export const PdfSplitSchema = z.object({
  fileId: z.string().regex(/^[a-f0-9]{32}$/),
  pageGroups: z.array(z.array(z.number().int().positive()).min(1).max(500)).min(2).max(20),
  outputName: pdfOutputName.default("split.pdf")
});

export const PdfRotateSchema = z.object({
  fileId: z.string().regex(/^[a-f0-9]{32}$/),
  degrees: z.union([z.literal(90), z.literal(180), z.literal(270)]),
  pages: z.array(z.number().int().positive()).min(1).max(2000).optional(),
  outputName: pdfOutputName.default("rotated.pdf")
});

export const WorkflowSchema = z.object({
  name: z.string().trim().min(1).max(120),
  triggerType: z.literal("task_completed").default("task_completed"),
  condition: z.object({ titleIncludes: z.string().trim().max(120).optional() }).default({}),
  actionType: z.literal("create_approval").default("create_approval"),
  enabled: z.boolean().default(true)
});

export const DocumentSchema = z.object({
  title: z.string().trim().min(1).max(180),
  content: z.string().max(50000).default(""),
  tags: z.array(z.string().trim().min(1).max(40)).max(30).default([])
});

export const DocumentUpdateSchema = DocumentSchema.partial();

export const ReadingItemSchema = z.object({
  kind: z.enum(["pdf", "epub", "article"]),
  title: z.string().trim().min(1).max(180),
  sourceUrl: z.string().trim().url().max(2048).or(z.literal("")).default(""),
  progress: z.number().int().min(0).max(100).default(0),
  status: z.enum(["unread", "reading", "finished"]).default("unread")
});

export const ReadingItemUpdateSchema = ReadingItemSchema.partial();

export const HighlightSchema = z.object({
  readingItemId: z.string().min(1),
  quote: z.string().trim().min(1).max(5000),
  note: z.string().trim().max(3000).default(""),
  location: z.string().trim().max(120).default("")
});

const identifier = z.string().trim().regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/);
const tagsSchema = z.array(z.string().trim().min(1).max(40)).max(30).default([]);
const stringRecord = z.record(z.string().max(2000)).default({});
const apiUrl = z.string().trim().max(2048).refine((value) => {
  const isHttpUrl = (candidate: string) => {
    try {
      return ["http:", "https:"].includes(new URL(candidate).protocol);
    } catch {
      return false;
    }
  };
  if (!/\{\{[A-Za-z_][A-Za-z0-9_]*\}\}/.test(value)) return isHttpUrl(value);
  const template = /\{\{[A-Za-z_][A-Za-z0-9_]*\}\}/g;
  return isHttpUrl(value.replace(template, "example.invalid")) ||
    isHttpUrl(value.replace(template, "https://example.invalid"));
}, "Enter a valid URL or a URL using {{VARIABLE}} placeholders.");

export const ApiCollectionSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).default("")
});

export const ApiEnvironmentSchema = z.object({
  name: z.string().trim().min(1).max(120)
});

export const ApiVariableSchema = z.object({
  name: identifier,
  value: z.string().max(4000),
  secret: z.boolean().default(false)
}).refine((value) => !value.secret || value.value.length > 0, {
  message: "Secret variables cannot be empty.",
  path: ["value"]
});

export const ApiRequestSchema = z.object({
  collectionId: z.string().min(1).nullable().default(null),
  environmentId: z.string().min(1).nullable().default(null),
  name: z.string().trim().min(1).max(120),
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  url: apiUrl,
  headers: stringRecord,
  params: stringRecord,
  body: z.string().max(1_000_000).default("")
});

export const ApiRequestRunSchema = z.object({
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  url: apiUrl,
  headers: stringRecord,
  params: stringRecord,
  body: z.string().max(1_000_000).default(""),
  environmentId: z.string().min(1).nullable().default(null),
  allowLocalTarget: z.boolean().default(false)
});

export const CodeSnippetSchema = z.object({
  title: z.string().trim().min(1).max(160),
  language: z.string().trim().min(1).max(40),
  code: z.string().min(1).max(50000),
  tags: tagsSchema
});

export const MonitoredEndpointSchema = z.object({
  name: z.string().trim().min(1).max(120),
  url: z.string().trim().url().max(2048),
  allowLocal: z.boolean().default(false)
});

export const NotificationAppSchema = z.object({
  name: z.string().trim().min(1).max(120)
});

export const NotificationSchema = z.object({
  title: z.string().trim().min(1).max(180).default("Orbita notification"),
  message: z.string().trim().min(1).max(5000),
  priority: z.number().int().min(0).max(10).default(0)
});

export const NotificationWebhookSchema = z.object({
  url: z.string().trim().url().max(2048)
});

export const MediaItemSchema = z.object({
  fileId: z.string().regex(/^[a-f0-9]{32}$/),
  title: z.string().trim().min(1).max(180),
  altText: z.string().trim().max(500).default("")
});

export const ShowcaseSchema = z.object({
  sourceType: z.enum(["project", "brag"]),
  sourceId: z.string().min(1),
  format: z.enum(["html", "markdown"])
});

export const PhishingScanSchema = z.object({
  text: z.string().trim().min(1).max(5000)
});

export const BlockRuleSchema = z.object({
  kind: z.enum(["ip", "user_agent"]),
  value: z.string().trim().min(1).max(300),
  reason: z.string().trim().max(500).default(""),
  enabled: z.boolean().default(true)
});

export const DeviceSchema = z.object({
  name: z.string().trim().min(1).max(120),
  endpoint: z.string().trim().url().max(2048),
  allowLocal: z.boolean().default(false)
});

export const APP_NAME = "Orbita";

export function hasRole(role: UserRole, allowed: readonly UserRole[]): boolean {
  return allowed.includes(role);
}
