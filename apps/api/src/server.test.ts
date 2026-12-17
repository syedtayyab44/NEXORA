import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "./server.js";
import { openDatabase } from "@orbita/db";
import { PDFDocument } from "pdf-lib";
import { resolvePublicAddresses, validateAuditUrl } from "./services/website-audit.js";
import { assertSafeOutboundUrl, analyzePhishingText, exportBlockRules, makeShowcase } from "./services/phase4.js";

type TestServer = Awaited<ReturnType<typeof buildServer>>;

async function registerCookie(app: TestServer, email: string, workspaceName = "Test Workspace") {
  const registration = await app.inject({
    method: "POST",
    url: "/api/auth/register",
    payload: {
      email,
      password: "a-very-secure-test-password",
      displayName: "Test Owner",
      workspaceName
    }
  });
  const setCookie = registration.headers["set-cookie"];
  return (Array.isArray(setCookie) ? setCookie[0] : setCookie)?.split(";")[0] ?? "";
}

function multipartPdf(boundary: string, filename: string, pdf: Uint8Array) {
  return Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/pdf\r\n\r\n`),
    Buffer.from(pdf),
    Buffer.from(`\r\n--${boundary}--\r\n`)
  ]);
}

describe("account session flow", () => {
  let directory: string;
  let app: Awaited<ReturnType<typeof buildServer>>;

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), "orbita-api-"));
    process.env.DATABASE_URL = `file:${join(directory, "orbita.db")}`;
    process.env.SESSION_SECRET = "test-session-secret-with-at-least-32-chars";
    process.env.BACKUP_ENCRYPTION_KEY = "a".repeat(64);
    process.env.NODE_ENV = "test";
    app = await buildServer();
  });

  afterEach(async () => {
    await app.close();
    delete process.env.DATABASE_URL;
    delete process.env.SESSION_SECRET;
    delete process.env.BACKUP_ENCRYPTION_KEY;
    delete process.env.NODE_ENV;
    rmSync(directory, { recursive: true, force: true });
  });

  it("registers an owner, authenticates the session cookie, and rejects duplicate accounts", async () => {
    const registration = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: {
        email: " Owner@Example.com ",
        password: "a-very-secure-test-password",
        displayName: "Orbita Owner",
        workspaceName: "Test Studio"
      }
    });
    expect(registration.statusCode).toBe(201);
    const setCookie = registration.headers["set-cookie"];
    expect(setCookie).toBeDefined();
    const cookieHeader = (Array.isArray(setCookie) ? setCookie[0] : setCookie)?.split(";")[0];

    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: cookieHeader } });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({
      email: "owner@example.com",
      displayName: "Orbita Owner",
      workspaceName: "Test Studio",
      role: "Owner"
    });

    const duplicate = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: {
        email: "owner@example.com",
        password: "a-very-secure-test-password",
        displayName: "Other",
        workspaceName: "Other"
      }
    });
    expect(duplicate.statusCode).toBe(409);
  });

  it("sets hardened production cookie flags without returning the session token", async () => {
    process.env.NODE_ENV = "production";
    const registration = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: {
        email: "cookie@example.com",
        password: "a-very-secure-test-password",
        displayName: "Cookie Test",
        workspaceName: "Cookie Workspace"
      }
    });
    const setCookie = registration.headers["set-cookie"];
    const cookie = Array.isArray(setCookie) ? setCookie[0] : setCookie;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(registration.json()).not.toHaveProperty("token");
    expect(registration.json()).not.toHaveProperty("passwordHash");
  });

  it("denies Client access to member-only Dev Studio routes", async () => {
    const cookie = await registerCookie(app, "client-role@example.com");
    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
    expect((await app.inject({ method: "GET", url: "/api/dev-studio/collections", headers: { cookie } })).statusCode).toBe(200);

    await app.close();
    const { sqlite } = await openDatabase();
    sqlite.prepare("UPDATE memberships SET role = 'Client' WHERE user_id = ?").run(me.json().id);
    sqlite.close();
    app = await buildServer();

    expect((await app.inject({ method: "GET", url: "/api/dev-studio/collections", headers: { cookie } })).statusCode).toBe(403);
    expect((await app.inject({
      method: "POST",
      url: "/api/dev-studio/collections",
      headers: { cookie },
      payload: { name: "Client attempt" }
    })).statusCode).toBe(403);
  });

  it("requires a valid password and signed-in session", async () => {
    const unauthenticated = await app.inject({ method: "GET", url: "/api/auth/me" });
    expect(unauthenticated.statusCode).toBe(401);

    const invalidRegistration = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: {
        email: "person@example.com",
        password: "short",
        displayName: "Person",
        workspaceName: "Workspace"
      }
    });
    expect(invalidRegistration.statusCode).toBe(400);
  });

  it("scopes daily-loop records by workspace and requires a one-time approval review", async () => {
    const ownerRegistration = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: {
        email: "owner@example.com",
        password: "a-very-secure-test-password",
        displayName: "Owner",
        workspaceName: "Owner Workspace"
      }
    });
    const ownerCookieHeader = ownerRegistration.headers["set-cookie"];
    const ownerCookie = (Array.isArray(ownerCookieHeader) ? ownerCookieHeader[0] : ownerCookieHeader)?.split(";")[0] ?? "";

    const projectResponse = await app.inject({
      method: "POST",
      url: "/api/projects",
      headers: { cookie: ownerCookie },
      payload: { name: "Launch", description: "First delivery" }
    });
    expect(projectResponse.statusCode).toBe(201);
    const projectId = projectResponse.json().id as string;
    const taskResponse = await app.inject({
      method: "POST",
      url: "/api/tasks",
      headers: { cookie: ownerCookie },
      payload: { projectId, title: "Review scope" }
    });
    expect(taskResponse.statusCode).toBe(201);
    const agents = await app.inject({ method: "GET", url: "/api/agents", headers: { cookie: ownerCookie } });
    expect(agents.json()).toHaveLength(3);
    const skills = await app.inject({ method: "GET", url: "/api/skills", headers: { cookie: ownerCookie } });
    expect(skills.json().skills).toContain("lead-audit.md");
    const runtimePrompt = await app.inject({
      method: "GET",
      url: `/api/agents/${agents.json()[0].id}/runtime-prompt`,
      headers: { cookie: ownerCookie }
    });
    expect(runtimePrompt.statusCode).toBe(200);
    expect(runtimePrompt.json().systemPrompt).toContain("## Skill: lead-audit.md");
    const unsafeSkill = await app.inject({ method: "GET", url: "/api/skills/..", headers: { cookie: ownerCookie } });
    expect(unsafeSkill.statusCode).toBe(404);

    const memoryResponse = await app.inject({
      method: "POST",
      url: "/api/memories",
      headers: { cookie: ownerCookie },
      payload: { title: "Workspace preference", content: "Keep release notes concise.", tags: ["writing"] }
    });
    expect(memoryResponse.statusCode).toBe(201);
    const memories = await app.inject({ method: "GET", url: "/api/memories?q=release", headers: { cookie: ownerCookie } });
    expect(memories.json()).toHaveLength(1);

    const approvalResponse = await app.inject({
      method: "POST",
      url: "/api/approvals",
      headers: { cookie: ownerCookie },
      payload: { type: "email_draft", title: "Draft only", payload: "No message is sent by approval." }
    });
    expect(approvalResponse.statusCode).toBe(201);
    const approvalId = approvalResponse.json().id as string;
    const editApproval = await app.inject({
      method: "PATCH",
      url: `/api/approvals/${approvalId}`,
      headers: { cookie: ownerCookie },
      payload: { title: "Reviewed draft", payload: "Edited before approval." }
    });
    expect(editApproval.json().title).toBe("Reviewed draft");
    const review = await app.inject({
      method: "POST",
      url: `/api/approvals/${approvalId}/review`,
      headers: { cookie: ownerCookie },
      payload: { decision: "approve" }
    });
    expect(review.statusCode).toBe(200);
    expect(review.json().status).toBe("approved");
    const duplicateReview = await app.inject({
      method: "POST",
      url: `/api/approvals/${approvalId}/review`,
      headers: { cookie: ownerCookie },
      payload: { decision: "approve" }
    });
    expect(duplicateReview.statusCode).toBe(409);

    const workflow = await app.inject({
      method: "POST",
      url: "/api/workflows",
      headers: { cookie: ownerCookie },
      payload: { name: "Review completed work", condition: { titleIncludes: "Review" } }
    });
    expect(workflow.statusCode).toBe(201);
    const taskDone = await app.inject({
      method: "PATCH",
      url: `/api/tasks/${taskResponse.json().id}`,
      headers: { cookie: ownerCookie },
      payload: { status: "done" }
    });
    expect(taskDone.statusCode).toBe(200);
    const workflowApprovals = await app.inject({ method: "GET", url: "/api/approvals", headers: { cookie: ownerCookie } });
    expect(workflowApprovals.json().some((item: { title: string }) => item.title.includes("Review completed work"))).toBe(true);

    const lead = await app.inject({
      method: "POST",
      url: "/api/leads",
      headers: { cookie: ownerCookie },
      payload: { name: "Potential client", source: "manual_url", sourceDetail: "https://example.com/contact" }
    });
    expect(lead.statusCode).toBe(201);
    expect(lead.json().sourceDetail).toBe("https://example.com/contact");

    const ticket = await app.inject({
      method: "POST",
      url: "/api/tickets",
      headers: { cookie: ownerCookie },
      payload: { subject: "Setup question", requester: "person@example.com", body: "How do I use the workspace?" }
    });
    expect(ticket.statusCode).toBe(201);
    const ticketUpdate = await app.inject({
      method: "PATCH",
      url: `/api/tickets/${ticket.json().id}`,
      headers: { cookie: ownerCookie },
      payload: { status: "resolved" }
    });
    expect(ticketUpdate.json().status).toBe("resolved");
    const milestone = await app.inject({
      method: "POST",
      url: "/api/milestones",
      headers: { cookie: ownerCookie },
      payload: { title: "First milestone", description: "Recorded locally" }
    });
    expect(milestone.statusCode).toBe(201);

    const document = await app.inject({
      method: "POST",
      url: "/api/documents",
      headers: { cookie: ownerCookie },
      payload: { title: "Team notes", content: "First version", tags: ["ops"] }
    });
    expect(document.statusCode).toBe(201);
    const documentId = document.json().id as string;
    await app.inject({
      method: "PATCH",
      url: `/api/documents/${documentId}`,
      headers: { cookie: ownerCookie },
      payload: { content: "Updated notes" }
    });
    const versions = await app.inject({
      method: "GET",
      url: `/api/documents/${documentId}/versions`,
      headers: { cookie: ownerCookie }
    });
    expect(versions.json()).toHaveLength(2);

    const readingItem = await app.inject({
      method: "POST",
      url: "/api/reading",
      headers: { cookie: ownerCookie },
      payload: { kind: "article", title: "Local-first design", sourceUrl: "https://example.com/article" }
    });
    const highlight = await app.inject({
      method: "POST",
      url: "/api/highlights",
      headers: { cookie: ownerCookie },
      payload: { readingItemId: readingItem.json().id, quote: "A useful idea", note: "Apply to the workspace." }
    });
    expect(highlight.statusCode).toBe(201);
    const brag = await app.inject({ method: "POST", url: "/api/brag/generate", headers: { cookie: ownerCookie } });
    expect(brag.json().markdown).toContain("Review scope");
    expect(brag.json().markdown).toContain("Setup question");
    expect(brag.json().markdown).toContain("First milestone");
    const bragHtml = await app.inject({ method: "GET", url: "/api/brag/export?format=html", headers: { cookie: ownerCookie } });
    expect(bragHtml.statusCode).toBe(200);
    expect(bragHtml.headers["content-type"]).toContain("text/html");
    expect(bragHtml.body).toContain("First milestone");

    const otherRegistration = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: {
        email: "other@example.com",
        password: "a-different-secure-password",
        displayName: "Other",
        workspaceName: "Other Workspace"
      }
    });
    const otherCookieHeader = otherRegistration.headers["set-cookie"];
    const otherCookie = (Array.isArray(otherCookieHeader) ? otherCookieHeader[0] : otherCookieHeader)?.split(";")[0] ?? "";
    const otherProjects = await app.inject({ method: "GET", url: "/api/projects", headers: { cookie: otherCookie } });
    expect(otherProjects.json()).toEqual([]);
    const otherTasks = await app.inject({ method: "GET", url: "/api/tasks", headers: { cookie: otherCookie } });
    expect(otherTasks.json()).toEqual([]);
  });

  it("keeps uploaded paths workspace-scoped and verifies encrypted database snapshots", async () => {
    const registration = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: {
        email: "vault@example.com",
        password: "a-very-secure-test-password",
        displayName: "Vault Owner",
        workspaceName: "Vault"
      }
    });
    const setCookie = registration.headers["set-cookie"];
    const cookie = (Array.isArray(setCookie) ? setCookie[0] : setCookie)?.split(";")[0] ?? "";
    const boundary = "----orbita-upload-boundary";
    const upload = await app.inject({
      method: "POST",
      url: "/api/files",
      headers: { cookie, "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="../private.txt"\r\nContent-Type: text/plain\r\n\r\nsafe contents\r\n--${boundary}--\r\n`
    });
    expect(upload.statusCode).toBe(201);
    expect(upload.json().originalName).toBe("private.txt");
    expect(upload.json().size).toBeGreaterThan(0);
    const download = await app.inject({
      method: "GET",
      url: `/api/files/${upload.json().id}/download`,
      headers: { cookie }
    });
    expect(download.statusCode).toBe(200);
    expect(download.body).toContain("safe contents");

    const preview = await app.inject({
      method: "GET",
      url: `/api/files/${upload.json().id}/preview`,
      headers: { cookie }
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.headers["content-security-policy"]).toContain("sandbox");
    const badRename = await app.inject({
      method: "POST",
      url: `/api/files/${upload.json().id}/rename-request`,
      headers: { cookie },
      payload: { originalName: "../outside.txt" }
    });
    expect(badRename.statusCode, badRename.body).toBe(400);
    const badMove = await app.inject({
      method: "POST",
      url: `/api/files/${upload.json().id}/move-request`,
      headers: { cookie },
      payload: { folderPath: "../outside" }
    });
    expect(badMove.statusCode).toBe(400);
    const traversalPreview = await app.inject({
      method: "GET",
      url: `/api/files/${encodeURIComponent("../private.txt")}/preview`,
      headers: { cookie }
    });
    expect(traversalPreview.statusCode).not.toBe(200);
    const forgedDeleteApproval = await app.inject({
      method: "POST",
      url: "/api/approvals",
      headers: { cookie },
      payload: {
        type: "file_task",
        title: "Invalid delete",
        payload: JSON.stringify({ action: "delete", fileId: "../private.txt" })
      }
    });
    const forgedReview = await app.inject({
      method: "POST",
      url: `/api/approvals/${forgedDeleteApproval.json().id}/review`,
      headers: { cookie },
      payload: { decision: "approve" }
    });
    expect(forgedReview.statusCode).toBe(422);
    const renameRequest = await app.inject({
      method: "POST",
      url: `/api/files/${upload.json().id}/rename-request`,
      headers: { cookie },
      payload: { originalName: "renamed.txt" }
    });
    expect(renameRequest.statusCode).toBe(201);
    const renameReview = await app.inject({
      method: "POST",
      url: `/api/approvals/${renameRequest.json().approvalId}/review`,
      headers: { cookie },
      payload: { decision: "approve" }
    });
    expect(renameReview.statusCode).toBe(200);
    const moveRequest = await app.inject({
      method: "POST",
      url: `/api/files/${upload.json().id}/move-request`,
      headers: { cookie },
      payload: { folderPath: "Archive/2026" }
    });
    expect(moveRequest.statusCode).toBe(201);
    const moveReview = await app.inject({
      method: "POST",
      url: `/api/approvals/${moveRequest.json().approvalId}/review`,
      headers: { cookie },
      payload: { decision: "approve" }
    });
    expect(moveReview.statusCode).toBe(200);
    const moved = await app.inject({ method: "GET", url: "/api/files", headers: { cookie } });
    expect(moved.json()[0]).toMatchObject({ originalName: "renamed.txt", folderPath: "Archive/2026" });
    const deleteRequest = await app.inject({
      method: "POST",
      url: `/api/files/${upload.json().id}/delete-request`,
      headers: { cookie }
    });
    expect(deleteRequest.statusCode).toBe(201);
    const stillPresent = await app.inject({
      method: "GET",
      url: `/api/files/${upload.json().id}/download`,
      headers: { cookie }
    });
    expect(stillPresent.statusCode).toBe(200);
    const deleteApproval = await app.inject({
      method: "POST",
      url: `/api/approvals/${deleteRequest.json().approvalId}/review`,
      headers: { cookie },
      payload: { decision: "approve" }
    });
    expect(deleteApproval.statusCode).toBe(200);
    const deleted = await app.inject({
      method: "GET",
      url: `/api/files/${upload.json().id}/download`,
      headers: { cookie }
    });
    expect(deleted.statusCode).toBe(404);

    const backup = await app.inject({ method: "POST", url: "/api/backups", headers: { cookie } });
    expect(backup.statusCode).toBe(201);
    const backupId = backup.json().id as string;
    const verified = await app.inject({ method: "POST", url: `/api/backups/${backupId}/verify`, headers: { cookie } });
    expect(verified.json().verified).toBe(true);

    writeFileSync(join(directory, "backups", `${backupId}.orbita`), "tampered snapshot");
    const corrupted = await app.inject({ method: "POST", url: `/api/backups/${backupId}/verify`, headers: { cookie } });
    expect(corrupted.statusCode).toBe(422);
  });

  it("blocks private website audit targets before making requests", async () => {
    expect(() => validateAuditUrl("http://127.0.0.1/")).toThrow(/private|reserved/i);
    expect(() => validateAuditUrl("https://[::1]/")).toThrow(/private|reserved/i);
    await expect(resolvePublicAddresses(
      new URL("https://public.example"),
      async () => [{ address: "10.0.0.8", family: 4 }]
    )).rejects.toThrow(/private|reserved/i);

    const cookie = await registerCookie(app, "audit@example.com");
    const lead = await app.inject({
      method: "POST",
      url: "/api/leads",
      headers: { cookie },
      payload: { name: "Local target", source: "manual_url", sourceDetail: "http://127.0.0.1" }
    });
    const audit = await app.inject({
      method: "POST",
      url: `/api/leads/${lead.json().id}/website-audit`,
      headers: { cookie },
      payload: { url: "http://127.0.0.1" }
    });
    expect(audit.statusCode).toBe(400);
  });

  it("imports CSV leads with provenance and applies suppression", async () => {
    const cookie = await registerCookie(app, "csv@example.com");
    const suppression = await app.inject({
      method: "POST",
      url: "/api/suppression",
      headers: { cookie },
      payload: { email: "optout@example.com", reason: "Unsubscribed" }
    });
    expect(suppression.statusCode).toBe(201);
    const imported = await app.inject({
      method: "POST",
      url: "/api/leads/import",
      headers: { cookie },
      payload: {
        sourceDetail: "launch.csv",
        csv: "name,email,company\nOpted Out,optout@example.com,Example Inc\nPotential,person@business.test,Business"
      }
    });
    expect(imported.statusCode).toBe(201);
    expect(imported.json().imported).toBe(2);
    const leads = await app.inject({ method: "GET", url: "/api/leads", headers: { cookie } });
    expect(leads.json()).toEqual(expect.arrayContaining([
      expect.objectContaining({ email: "optout@example.com", status: "suppressed", score: 0, source: "csv", sourceDetail: "launch.csv · row 2" }),
      expect.objectContaining({ email: "person@business.test", status: "new", score: 100, sourceDetail: "launch.csv · row 3" })
    ]));
  });

  it("keeps outreach and ticket replies as approval-gated drafts", async () => {
    const cookie = await registerCookie(app, "drafts@example.com");
    await app.inject({
      method: "POST",
      url: "/api/suppression",
      headers: { cookie },
      payload: { email: "optout@example.com" }
    });
    const blockedDraft = await app.inject({
      method: "POST",
      url: "/api/outreach-drafts",
      headers: { cookie },
      payload: { recipient: "optout@example.com", subject: "Hello", body: "A draft" }
    });
    expect(blockedDraft.statusCode).toBe(409);
    const outreach = await app.inject({
      method: "POST",
      url: "/api/outreach-drafts",
      headers: { cookie },
      payload: { recipient: "person@example.com", subject: "Hello", body: "First draft" }
    });
    expect(outreach.statusCode).toBe(201);
    const edit = await app.inject({
      method: "PATCH",
      url: `/api/approvals/${outreach.json().approvalId}`,
      headers: { cookie },
      payload: { payload: "Edited draft" }
    });
    expect(edit.statusCode).toBe(200);
    const reviewed = await app.inject({
      method: "POST",
      url: `/api/approvals/${outreach.json().approvalId}/review`,
      headers: { cookie },
      payload: { decision: "approve" }
    });
    expect(reviewed.statusCode).toBe(200);
    const draft = await app.inject({ method: "GET", url: "/api/outreach-drafts", headers: { cookie } });
    expect(draft.json()[0]).toMatchObject({ body: "Edited draft", status: "approved" });

    const ticket = await app.inject({
      method: "POST",
      url: "/api/tickets",
      headers: { cookie },
      payload: { subject: "Help", requester: "person@example.com", body: "Need help", slaHours: 2 }
    });
    expect(ticket.json().slaDueAt).toBeGreaterThan(Date.now());
    const canned = await app.inject({ method: "GET", url: "/api/canned-replies", headers: { cookie } });
    expect(canned.json().length).toBeGreaterThan(0);
    const replyDraft = await app.inject({
      method: "POST",
      url: `/api/tickets/${ticket.json().id}/reply-drafts`,
      headers: { cookie },
      payload: { body: "Thanks, we are investigating." }
    });
    expect(replyDraft.statusCode).toBe(201);
    const approvals = await app.inject({ method: "GET", url: "/api/approvals", headers: { cookie } });
    expect(approvals.json().some((approval: { id: string; type: string; status: string }) =>
      approval.id === replyDraft.json().approvalId && approval.type === "ticket_reply" && approval.status === "pending"
    )).toBe(true);
  });

  it("merges, inspects, extracts, splits, and rotates local PDFs", async () => {
    const cookie = await registerCookie(app, "pdf@example.com");
    const pdfOne = await PDFDocument.create();
    const firstPage = pdfOne.addPage([300, 400]);
    firstPage.drawText("Orbita first PDF");
    pdfOne.setTitle("First PDF");
    const pdfTwo = await PDFDocument.create();
    pdfTwo.addPage([300, 400]).drawText("Orbita second PDF");
    const boundary = "----orbita-pdf-boundary";
    const uploaded = [];
    for (const [filename, bytes] of [["first.pdf", await pdfOne.save()], ["second.pdf", await pdfTwo.save()]] as const) {
      const response = await app.inject({
        method: "POST",
        url: "/api/files",
        headers: { cookie, "content-type": `multipart/form-data; boundary=${boundary}` },
        payload: multipartPdf(boundary, filename, bytes)
      });
      expect(response.statusCode).toBe(201);
      uploaded.push(response.json().id as string);
    }
    const metadata = await app.inject({
      method: "POST",
      url: "/api/pdf/metadata",
      headers: { cookie },
      payload: { fileId: uploaded[0] }
    });
    expect(metadata.statusCode).toBe(200);
    expect(metadata.json()).toMatchObject({ title: "First PDF", pageCount: 1 });
    const text = await app.inject({
      method: "POST",
      url: "/api/pdf/text",
      headers: { cookie },
      payload: { fileId: uploaded[0] }
    });
    expect(text.statusCode, text.body).toBe(200);
    expect(text.json().text).toContain("Orbita first PDF");
    const merged = await app.inject({
      method: "POST",
      url: "/api/pdf/merge",
      headers: { cookie },
      payload: { fileIds: uploaded, outputName: "merged.pdf" }
    });
    expect(merged.statusCode).toBe(201);
    const mergedMetadata = await app.inject({
      method: "POST",
      url: "/api/pdf/metadata",
      headers: { cookie },
      payload: { fileId: merged.json().id }
    });
    expect(mergedMetadata.json().pageCount).toBe(2);
    const split = await app.inject({
      method: "POST",
      url: "/api/pdf/split",
      headers: { cookie },
      payload: { fileId: merged.json().id, pageGroups: [[1], [2]] }
    });
    expect(split.statusCode).toBe(201);
    expect(split.json().files).toHaveLength(2);
    const rotated = await app.inject({
      method: "POST",
      url: "/api/pdf/rotate",
      headers: { cookie },
      payload: { fileId: uploaded[0], degrees: 90 }
    });
    expect(rotated.statusCode).toBe(201);
    const rotatedMetadata = await app.inject({
      method: "POST",
      url: "/api/pdf/metadata",
      headers: { cookie },
      payload: { fileId: rotated.json().id }
    });
    expect(rotatedMetadata.json().pages[0].rotation).toBe(90);
  });

  it("restores a verified workspace snapshot only after an approval", async () => {
    const cookie = await registerCookie(app, "restore@example.com", "Restore Workspace");
    const before = await app.inject({
      method: "POST",
      url: "/api/tasks",
      headers: { cookie },
      payload: { title: "Included in snapshot" }
    });
    const boundary = "----orbita-restore-boundary";
    const savedFile = await app.inject({
      method: "POST",
      url: "/api/files",
      headers: { cookie, "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="snapshot.txt"\r\nContent-Type: text/plain\r\n\r\nsnapshot file contents\r\n--${boundary}--\r\n`
    });
    expect(savedFile.statusCode).toBe(201);
    const savedLead = await app.inject({
      method: "POST",
      url: "/api/leads",
      headers: { cookie },
      payload: { name: "Snapshot lead", email: "saved@example.com", source: "manual", sourceDetail: "snapshot test" }
    });
    const savedDraft = await app.inject({
      method: "POST",
      url: "/api/outreach-drafts",
      headers: { cookie },
      payload: { leadId: savedLead.json().id, recipient: "saved@example.com", subject: "Snapshot", body: "Snapshot draft" }
    });
    expect(savedDraft.statusCode).toBe(201);
    const savedCollection = await app.inject({
      method: "POST",
      url: "/api/dev-studio/collections",
      headers: { cookie },
      payload: { name: "Snapshot collection", description: "Included in the backup" }
    });
    expect(savedCollection.statusCode).toBe(201);
    const savedEnvironment = await app.inject({
      method: "POST",
      url: "/api/dev-studio/environments",
      headers: { cookie },
      payload: { name: "Snapshot environment" }
    });
    const savedVariable = await app.inject({
      method: "PUT",
      url: `/api/dev-studio/environments/${savedEnvironment.json().id}/variables`,
      headers: { cookie },
      payload: { name: "API_SECRET", value: "private-value", secret: true }
    });
    expect(savedVariable.statusCode).toBe(200);
    const backup = await app.inject({ method: "POST", url: "/api/backups", headers: { cookie } });
    expect(backup.statusCode).toBe(201);
    await app.inject({
      method: "POST",
      url: "/api/tasks",
      headers: { cookie },
      payload: { title: "Removed by restore" }
    });
    const postSnapshotFile = await app.inject({
      method: "POST",
      url: "/api/files",
      headers: { cookie, "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="later.txt"\r\nContent-Type: text/plain\r\n\r\nlater file\r\n--${boundary}--\r\n`
    });
    expect(postSnapshotFile.statusCode).toBe(201);
    await app.inject({
      method: "POST",
      url: "/api/dev-studio/collections",
      headers: { cookie },
      payload: { name: "Later collection" }
    });
    const wrongConfirmation = await app.inject({
      method: "POST",
      url: `/api/backups/${backup.json().id}/restore-request`,
      headers: { cookie },
      payload: { confirmWorkspaceName: "Wrong name" }
    });
    expect(wrongConfirmation.statusCode).toBe(400);
    const request = await app.inject({
      method: "POST",
      url: `/api/backups/${backup.json().id}/restore-request`,
      headers: { cookie },
      payload: { confirmWorkspaceName: "Restore Workspace" }
    });
    expect(request.statusCode).toBe(201);
    const pendingTasks = await app.inject({ method: "GET", url: "/api/tasks", headers: { cookie } });
    expect(pendingTasks.json()).toHaveLength(2);
    const approval = await app.inject({
      method: "POST",
      url: `/api/approvals/${request.json().approvalId}/review`,
      headers: { cookie },
      payload: { decision: "approve" }
    });
    expect(approval.statusCode).toBe(200);
    const restoredTasks = await app.inject({ method: "GET", url: "/api/tasks", headers: { cookie } });
    expect(restoredTasks.json()).toHaveLength(1);
    expect(restoredTasks.json()[0].id).toBe(before.json().id);
    const restoredFiles = await app.inject({ method: "GET", url: "/api/files", headers: { cookie } });
    expect(restoredFiles.json()).toHaveLength(1);
    const restoredFile = await app.inject({
      method: "GET",
      url: `/api/files/${savedFile.json().id}/download`,
      headers: { cookie }
    });
    expect(restoredFile.body).toContain("snapshot file contents");
    const restoredDrafts = await app.inject({ method: "GET", url: "/api/outreach-drafts", headers: { cookie } });
    expect(restoredDrafts.json()).toMatchObject([
      { approvalId: savedDraft.json().approvalId, body: "Snapshot draft", status: "pending" }
    ]);
    const restoredCollections = await app.inject({ method: "GET", url: "/api/dev-studio/collections", headers: { cookie } });
    expect(restoredCollections.json()).toMatchObject([{ id: savedCollection.json().id, name: "Snapshot collection" }]);
    const restoredVariables = await app.inject({
      method: "GET",
      url: `/api/dev-studio/environments/${savedEnvironment.json().id}/variables`,
      headers: { cookie }
    });
    expect(restoredVariables.json()).toMatchObject([{ name: "API_SECRET", value: "", secret: 1, hasValue: 1 }]);
  });

  it("blocks private API Lab targets and saves phishing scan history", async () => {
    const cookie = await registerCookie(app, "phase4-security@example.com");
    const blocked = await app.inject({
      method: "POST",
      url: "/api/dev-studio/run",
      headers: { cookie },
      payload: {
        method: "GET", url: "http://127.0.0.1/api/health", headers: {}, params: {}, body: "",
        environmentId: null, allowLocalTarget: false
      }
    });
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json().error).toMatch(/private|local-target/i);

    const scan = await app.inject({
      method: "POST",
      url: "/api/security/phishing-scans",
      headers: { cookie },
      payload: { text: "Urgent! verify your password at http://192.168.1.1/login?redirect=https://secure.example" }
    });
    expect(scan.statusCode).toBe(201);
    expect(scan.json().riskScore).toBe(85);
    const history = await app.inject({ method: "GET", url: "/api/security/phishing-scans", headers: { cookie } });
    expect(history.json()[0]).toMatchObject({ riskScore: 85, text: expect.stringContaining("192.168.1.1") });
  });

  it("authenticates notification delivery with a one-time app token", async () => {
    const cookie = await registerCookie(app, "phase4-notify@example.com");
    const created = await app.inject({
      method: "POST",
      url: "/api/notification-apps",
      headers: { cookie },
      payload: { name: "CLI" }
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().token).toBeTruthy();

    const unauthenticated = await app.inject({ method: "POST", url: "/api/notify", payload: { message: "hello" } });
    expect(unauthenticated.statusCode).toBe(401);
    const delivered = await app.inject({
      method: "POST",
      url: "/api/notify",
      headers: { authorization: `Bearer ${created.json().token}` },
      payload: { message: "hello from the CLI", priority: 5 }
    });
    expect(delivered.statusCode).toBe(202);
    expect(delivered.json().status).toBe("stored");
    const history = await app.inject({ method: "GET", url: "/api/notifications", headers: { cookie } });
    expect(history.json()[0]).toMatchObject({ message: "hello from the CLI", priority: 5, deliveryStatus: "stored" });
  });

  it("requires explicit local-dev opt-in and produces safe rule/showcase exports", async () => {
    await expect(assertSafeOutboundUrl("http://127.0.0.1", false)).rejects.toThrow(/private|local-target/i);
    const rules = exportBlockRules([
      { kind: "ip", value: "203.0.113.12", enabled: true },
      { kind: "user_agent", value: "OrbitaBot.*", enabled: true }
    ]);
    expect(rules.nginx).toContain("deny 203.0.113.12;");
    expect(rules.nginx).toContain("OrbitaBot");
    expect(rules.caddy).toContain("remote_ip 203.0.113.12");
    expect(rules.caddy).toContain("header_regexp User-Agent");

    const showcase = makeShowcase("<script>alert(1)</script>", "<img src=x onerror=alert(1)>", "project", "html");
    expect(showcase).toContain("&lt;script&gt;");
    expect(showcase).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(showcase).not.toContain("<script>alert(1)</script>");
    const markdownShowcase = makeShowcase("Portfolio", "[click](javascript:alert(1))", "project", "markdown");
    expect(markdownShowcase).not.toContain("javascript:");

    const score = analyzePhishingText("Urgent: verify your password at http://192.168.1.1/");
    expect(score.riskScore).toBeGreaterThanOrEqual(60);
    expect(score.explanations).toEqual(expect.arrayContaining([
      expect.stringContaining("insecure HTTP"), expect.stringContaining("numeric IP"), expect.stringContaining("Urgent")
    ]));
  });

  it("holds Phase 4 record deletion in Needs You until explicitly approved", async () => {
    const cookie = await registerCookie(app, "phase4-approval@example.com");
    const snippet = await app.inject({
      method: "POST",
      url: "/api/dev-studio/snippets",
      headers: { cookie },
      payload: { title: "Keep until reviewed", language: "text", code: "safe" }
    });
    const deletion = await app.inject({
      method: "DELETE",
      url: `/api/dev-studio/snippets/${snippet.json().id}`,
      headers: { cookie }
    });
    expect(deletion.statusCode).toBe(202);
    const beforeReview = await app.inject({ method: "GET", url: "/api/dev-studio/snippets", headers: { cookie } });
    expect(beforeReview.json()).toHaveLength(1);
    const approval = await app.inject({
      method: "POST",
      url: `/api/approvals/${deletion.json().approvalId}/review`,
      headers: { cookie },
      payload: { decision: "approve" }
    });
    expect(approval.statusCode).toBe(200);
    const afterReview = await app.inject({ method: "GET", url: "/api/dev-studio/snippets", headers: { cookie } });
    expect(afterReview.json()).toEqual([]);
  });

  it("streams linked Vault media with byte ranges", async () => {
    const cookie = await registerCookie(app, "phase4-media@example.com");
    const boundary = "----orbita-media-boundary";
    const upload = await app.inject({
      method: "POST",
      url: "/api/files",
      headers: { cookie, "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="clip.mp4"\r\nContent-Type: video/mp4\r\n\r\n0123456789\r\n--${boundary}--\r\n`
    });
    expect(upload.statusCode).toBe(201);
    const media = await app.inject({
      method: "POST",
      url: "/api/media",
      headers: { cookie },
      payload: { fileId: upload.json().id, title: "Sample clip" }
    });
    expect(media.statusCode).toBe(201);
    const range = await app.inject({
      method: "GET",
      url: `/api/media/${media.json().id}/stream`,
      headers: { cookie, range: "bytes=2-5" }
    });
    expect(range.statusCode).toBe(206);
    expect(range.headers["content-range"]).toBe("bytes 2-5/10");
    expect(range.body).toBe("2345");
  });
});
