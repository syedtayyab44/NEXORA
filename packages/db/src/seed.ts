import { randomBytes, scrypt as scryptCallback } from "node:crypto";
import { promisify } from "node:util";
import { openDatabase } from "./index.js";

const scrypt = promisify(scryptCallback);

async function seed() {
  const { sqlite } = await openDatabase();
  const email = "demo@orbita.local";
  const existing = sqlite.prepare("SELECT id FROM users WHERE email = ?").get(email);
  if (existing) {
    sqlite.close();
    console.log("Seed account already exists; its credentials were not changed.");
    return;
  }
  const password = process.env.ORBITA_SEED_PASSWORD ?? randomBytes(18).toString("base64url");
  if (password.length < 12 || password.length > 128) {
    sqlite.close();
    throw new Error("ORBITA_SEED_PASSWORD must be between 12 and 128 characters.");
  }
  const salt = randomBytes(16).toString("hex");
  const hash = (await scrypt(password, salt, 64)) as Buffer;
  const passwordHash = `scrypt:${salt}:${hash.toString("hex")}`;
  const now = Date.now();
  const userId = randomBytes(16).toString("hex");
  const workspaceId = randomBytes(16).toString("hex");
  const projectId = randomBytes(16).toString("hex");
  const ticketId = randomBytes(16).toString("hex");
  const leadId = randomBytes(16).toString("hex");
  const insertCannedReply = sqlite.prepare(`
    INSERT INTO canned_replies (id, workspace_id, title, body, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  sqlite.transaction(() => {
    sqlite.prepare("INSERT INTO users (id, email, display_name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(userId, email, "Orbita Demo", passwordHash, now);
    sqlite.prepare("INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)")
      .run(workspaceId, "Demo Workspace", now);
    sqlite.prepare("INSERT INTO memberships (id, user_id, workspace_id, role, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(randomBytes(16).toString("hex"), userId, workspaceId, "Owner", now);
    const insertAgent = sqlite.prepare(`
      INSERT INTO agents (id, workspace_id, name, role, model, allowed_tools, skill_files, enabled, created_at, updated_at)
      VALUES (?, ?, ?, ?, '', '[]', ?, 0, ?, ?)
    `);
    for (const agent of [
      { name: "Research", role: "Research", skills: ["lead-audit.md", "doc-summarizer.md"] },
      { name: "Writer", role: "Writer", skills: ["weekly-brag.md", "doc-summarizer.md"] },
      { name: "Support", role: "Support", skills: ["reply-triage.md"] }
    ]) {
      insertAgent.run(randomBytes(16).toString("hex"), workspaceId, agent.name, agent.role, JSON.stringify(agent.skills), now, now);
    }
    sqlite.prepare("INSERT INTO projects (id, workspace_id, name, description, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(projectId, workspaceId, "Studio launch", "A sample project to explore Orbita's project and task workflow.", "active", now, now);
    sqlite.prepare(`
      INSERT INTO tasks (id, workspace_id, project_id, title, description, status, priority, assignee, due_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'todo', 'normal', '', NULL, ?, ?)
    `).run(randomBytes(16).toString("hex"), workspaceId, projectId, "Outline the launch checklist", "Break the first delivery into reviewable steps.", now, now);
    sqlite.prepare(`
      INSERT INTO leads (id, workspace_id, name, email, company, source, source_detail, score, status, created_at)
      VALUES (?, ?, ?, ?, ?, 'manual', ?, 0, 'new', ?)
    `).run(leadId, workspaceId, "Sample contact", null, "Example Studio", "Created by the local seed script", now);
    sqlite.prepare(`
      INSERT INTO tickets (id, workspace_id, subject, requester, body, status, sla_due_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?)
    `).run(ticketId, workspaceId, "Welcome to your local support inbox", "demo@orbita.local",
      "This seeded ticket is sample data you can update or resolve.", now + 24 * 60 * 60 * 1000, now, now);
    insertCannedReply.run(randomBytes(16).toString("hex"), workspaceId, "Acknowledgement",
      "Thanks for reaching out. We have received your message and will follow up soon.", now, now);
    insertCannedReply.run(randomBytes(16).toString("hex"), workspaceId, "Need more details",
      "Could you share a little more detail so we can investigate this for you?", now, now);
    insertCannedReply.run(randomBytes(16).toString("hex"), workspaceId, "Resolution",
      "This issue has been resolved. Please let us know if you need anything else.", now, now);
  })();
  sqlite.close();
  console.log(`Seed account: ${email}`);
  console.log(`Seed password: ${password}`);
}

seed().catch((error: unknown) => {
  console.error("Database seed failed:", error);
  process.exitCode = 1;
});
