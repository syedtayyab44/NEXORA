import type { FastifyInstance, FastifyReply } from "fastify";
import {
  PdfFileSchema,
  PdfMergeSchema,
  PdfRotateSchema,
  PdfSplitSchema
} from "@orbita/shared";
import { PDFDocument, degrees } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { openDatabase } from "@orbita/db";
import { requireRoles } from "../auth.js";
import { readWorkspaceFile, saveGeneratedFile } from "./vault.js";

type Sqlite = Awaited<ReturnType<typeof openDatabase>>["sqlite"];
type PdfFileResult =
  | { ok: true; contents: Buffer }
  | { ok: false; error: string; statusCode: 404 | 415 | 500 };
const maxCombinedInputBytes = 50 * 1024 * 1024;
const maxPageCount = 2_000;

function invalid(reply: FastifyReply, issues: unknown) {
  return reply.code(400).send({ error: "Invalid PDF operation request.", issues });
}

function pdfContents(bytes: Buffer) {
  if (bytes.length < 5 || bytes.subarray(0, 5).toString("ascii") !== "%PDF-") {
    throw new Error("Selected file is not a valid PDF.");
  }
}

function loadPdf(bytes: Buffer) {
  pdfContents(bytes);
  return PDFDocument.load(bytes);
}

function getFile(sqlite: Sqlite, workspaceId: string, fileId: string): PdfFileResult {
  try {
    const file = readWorkspaceFile(sqlite, workspaceId, fileId);
    if (!file) return { ok: false, error: "PDF file not found.", statusCode: 404 };
    if (String(file.metadata.mimeType).toLowerCase() !== "application/pdf") {
      return { ok: false, error: "Selected file must have the application/pdf MIME type.", statusCode: 415 };
    }
    return { ok: true, contents: file.contents };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "PDF file could not be read.", statusCode: 500 };
  }
}

export async function registerPdfRoutes(app: FastifyInstance, sqlite: Sqlite) {
  const readAccess = requireRoles(["Owner", "Member", "Client"]);
  const writeAccess = requireRoles(["Owner", "Member"]);

  app.post("/api/pdf/metadata", { preHandler: readAccess }, async (request, reply) => {
    const parsed = PdfFileSchema.safeParse(request.body);
    if (!parsed.success) return invalid(reply, parsed.error.issues);
    const user = request.userContext!;
    const source = getFile(sqlite, user.workspaceId, parsed.data.fileId);
    if (!source.ok) return reply.code(source.statusCode).send({ error: source.error });
    try {
      const document = await loadPdf(source.contents);
      return {
        fileId: parsed.data.fileId,
        pageCount: document.getPageCount(),
        title: document.getTitle(),
        author: document.getAuthor(),
        subject: document.getSubject(),
        creator: document.getCreator(),
        creationDate: document.getCreationDate()?.toISOString() ?? null,
        modifiedDate: document.getModificationDate()?.toISOString() ?? null,
        pages: document.getPages().map((page, index) => ({
          page: index + 1,
          width: page.getWidth(),
          height: page.getHeight(),
          rotation: page.getRotation().angle
        }))
      };
    } catch (error) {
      return reply.code(422).send({ error: error instanceof Error ? error.message : "PDF metadata could not be read." });
    }
  });

  app.post("/api/pdf/text", { preHandler: readAccess }, async (request, reply) => {
    const parsed = PdfFileSchema.safeParse(request.body);
    if (!parsed.success) return invalid(reply, parsed.error.issues);
    const user = request.userContext!;
    const source = getFile(sqlite, user.workspaceId, parsed.data.fileId);
    if (!source.ok) return reply.code(source.statusCode).send({ error: source.error });
    try {
      pdfContents(source.contents);
      const loadingTask = getDocument({ data: new Uint8Array(source.contents), verbosity: 0 });
      const document = await loadingTask.promise;
      if (document.numPages > maxPageCount) {
        await loadingTask.destroy();
        return reply.code(413).send({ error: "PDF exceeds the 2,000-page processing limit." });
      }
      const pages: string[] = [];
      let totalCharacters = 0;
      try {
        for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
          const page = await document.getPage(pageNumber);
          const content = await page.getTextContent();
          const text = content.items.map((item) => "str" in item ? item.str : "").join(" ");
          totalCharacters += text.length;
          if (totalCharacters > 2_000_000) {
            return reply.code(413).send({ error: "Extracted PDF text exceeds the 2 MB response limit." });
          }
          pages.push(text);
        }
      } finally {
        await loadingTask.destroy();
      }
      return { fileId: parsed.data.fileId, pageCount: pages.length, text: pages.join("\n\n") };
    } catch (error) {
      return reply.code(422).send({ error: error instanceof Error ? error.message : "PDF text could not be extracted." });
    }
  });

  app.post("/api/pdf/merge", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = PdfMergeSchema.safeParse(request.body);
    if (!parsed.success) return invalid(reply, parsed.error.issues);
    if (new Set(parsed.data.fileIds).size !== parsed.data.fileIds.length) {
      return reply.code(400).send({ error: "Choose each source PDF only once." });
    }
    const user = request.userContext!;
    const sources = parsed.data.fileIds.map((fileId) => getFile(sqlite, user.workspaceId, fileId));
    const missing = sources.find((source) => !source.ok);
    if (missing && !missing.ok) return reply.code(missing.statusCode).send({ error: missing.error });
    const sourceBytes = sources.reduce((total, source) => total + (source.ok ? source.contents.length : 0), 0);
    if (sourceBytes > maxCombinedInputBytes) return reply.code(413).send({ error: "Combined PDF input exceeds the 50 MB processing limit." });
    const output = await PDFDocument.create();
    try {
      for (const source of sources) {
        if (!source.ok) continue;
        const input = await loadPdf(source.contents);
        if (input.getPageCount() + output.getPageCount() > maxPageCount) {
          return reply.code(413).send({ error: "Merged PDF exceeds the 2,000-page processing limit." });
        }
        const pages = await output.copyPages(input, input.getPageIndices());
        pages.forEach((page) => output.addPage(page));
      }
    } catch (error) {
      return reply.code(422).send({ error: error instanceof Error ? error.message : "One of the selected PDFs could not be merged." });
    }
    const saved = saveGeneratedFile(sqlite, user, parsed.data.outputName, "application/pdf", await output.save());
    return reply.code(201).send(saved);
  });

  app.post("/api/pdf/split", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = PdfSplitSchema.safeParse(request.body);
    if (!parsed.success) return invalid(reply, parsed.error.issues);
    const user = request.userContext!;
    const source = getFile(sqlite, user.workspaceId, parsed.data.fileId);
    if (!source.ok) return reply.code(source.statusCode).send({ error: source.error });
    let input: PDFDocument;
    try {
      input = await loadPdf(source.contents);
    } catch (error) {
      return reply.code(422).send({ error: error instanceof Error ? error.message : "PDF could not be split." });
    }
    const pageCount = input.getPageCount();
    if (pageCount > maxPageCount) return reply.code(413).send({ error: "PDF exceeds the 2,000-page processing limit." });
    if (parsed.data.pageGroups.some((group) => group.some((page) => page > pageCount))) {
      return reply.code(400).send({ error: `Page groups must reference pages between 1 and ${pageCount}.` });
    }
    const baseName = parsed.data.outputName.replace(/\.pdf$/i, "");
    const outputs = [];
    for (const [index, group] of parsed.data.pageGroups.entries()) {
      const document = await PDFDocument.create();
      const pages = await document.copyPages(input, group.map((page) => page - 1));
      pages.forEach((page) => document.addPage(page));
      outputs.push(saveGeneratedFile(sqlite, user, `${baseName}-${index + 1}.pdf`, "application/pdf", await document.save()));
    }
    return reply.code(201).send({ files: outputs });
  });

  app.post("/api/pdf/rotate", { preHandler: writeAccess }, async (request, reply) => {
    const parsed = PdfRotateSchema.safeParse(request.body);
    if (!parsed.success) return invalid(reply, parsed.error.issues);
    const user = request.userContext!;
    const source = getFile(sqlite, user.workspaceId, parsed.data.fileId);
    if (!source.ok) return reply.code(source.statusCode).send({ error: source.error });
    let document: PDFDocument;
    try {
      document = await loadPdf(source.contents);
    } catch (error) {
      return reply.code(422).send({ error: error instanceof Error ? error.message : "PDF could not be rotated." });
    }
    if (document.getPageCount() > maxPageCount) return reply.code(413).send({ error: "PDF exceeds the 2,000-page processing limit." });
    const selectedPages = parsed.data.pages ? new Set(parsed.data.pages.map((page) => page - 1)) : null;
    if (selectedPages && [...selectedPages].some((page) => page < 0 || page >= document.getPageCount())) {
      return reply.code(400).send({ error: `Selected pages must be between 1 and ${document.getPageCount()}.` });
    }
    document.getPages().forEach((page, index) => {
      if (!selectedPages || selectedPages.has(index)) {
        page.setRotation(degrees((page.getRotation().angle + parsed.data.degrees) % 360));
      }
    });
    const saved = saveGeneratedFile(sqlite, user, parsed.data.outputName, "application/pdf", await document.save());
    return reply.code(201).send(saved);
  });
}
