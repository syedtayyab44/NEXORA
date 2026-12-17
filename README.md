# Orbita

Orbita is for individuals and small businesses who want one private, local-first place to run everyday work.
Everyday use cases: organize projects, tasks, Markdown notes, and PDFs; manage CRM leads and support tickets; automate with AI agents whose actions need approval; keep files local and create encrypted backups.

This repository contains a runnable pnpm monorepo with the Phase 1 foundation and completed Phase 2 CRM/project/support workflows, Phase 3 local knowledge/PDF/Vault workflows, and Phase 4 Dev Studio, monitoring, notification, media, and defensive-security workflows.

## Requirements

- Node.js 22.13 or newer (or 24 or newer)
- pnpm 10 (use `pnpm.cmd` in Windows PowerShell)
- Docker Compose v2 is optional

## Run locally (Windows PowerShell)

From the repository root:

```powershell
Copy-Item .env.example .env
pnpm.cmd install
pnpm.cmd seed
pnpm.cmd dev
```

If `.env` already exists, keep it and skip `Copy-Item`. Local development has a non-production session-secret fallback. For production or Docker, generate a unique secret with `node -p "require('node:crypto').randomBytes(32).toString('hex')"` and put it in `.env` as `SESSION_SECRET`. Set `ORBITA_SEED_PASSWORD` before seeding if you want to choose the demo account password; otherwise the seed command prints a random one-time password. The seed account is `demo@orbita.local`; alternatively, create an account in the web app.

- Web app: <http://localhost:5173>
- API health: <http://127.0.0.1:3001/api/health>

The database and Vault files are stored under `data/` by default. Set `DATABASE_URL=file:./data/another.db` for a different local database. For development, the API binds to `127.0.0.1:3001`; `API_HOST`, `API_PORT`, and `WEB_ORIGIN` can override these defaults.

`pnpm.cmd start` starts the built API only; run `pnpm.cmd build` first. The web development server is started by `pnpm.cmd dev`. To run migrations explicitly, use `pnpm.cmd db:migrate`.

## Optional Docker Compose

Copy `.env.example` to `.env`, set a unique `SESSION_SECRET`, then run:

```powershell
docker compose up --build
```

Open <http://localhost:8080>; the API is available at <http://127.0.0.1:3001/api/health>. SQLite, uploaded files, and backups persist in the named `orbita-data` volume. `docker compose down` preserves data; `docker compose down --volumes` removes it. Compose runs with production cookie settings. For access beyond localhost, use HTTPS through a trusted reverse proxy and set `ORBITA_WEB_ORIGIN` to the public origin.

## CLI and checks

Run these from PowerShell:

```powershell
pnpm.cmd --filter @orbita/cli orbita help
pnpm.cmd --filter @orbita/cli orbita init
pnpm.cmd --filter @orbita/cli orbita status
pnpm.cmd --filter @orbita/cli orbita notify "A task was completed"
pnpm.cmd --filter @orbita/cli orbita scan "https://example.com"
pnpm.cmd typecheck
pnpm.cmd build
pnpm.cmd test
```

`init` initializes the local SQLite database. `notify` requires `ORBITA_NOTIFY_TOKEN` from a notification app; `scan` requires `ORBITA_SESSION_COOKIE` from an authenticated browser session. Set these in the current PowerShell session with `$env:ORBITA_NOTIFY_TOKEN = "<token>"` or `$env:ORBITA_SESSION_COOKIE = "<cookie>"`. Keep both private. `ORBITA_API_URL` optionally changes the CLI API address.

The database schema is applied from ordered SQL files in `packages/db/migrations` and tracked in `schema_migrations`. The local adapter is SQLite; normal development does not require external services.

## Configuration and integrations

`.env.example` documents the settings. `BACKUP_ENCRYPTION_KEY` is optional, but required to create encrypted backups; use a private 64-character hexadecimal key and keep a separate secure copy. Losing it makes snapshots unreadable. `ORBITA_HTTP_ALLOWED_HOSTS` is an optional comma-separated exact-host allowlist for outbound API Lab, endpoint, and provider checks. Never use wildcards. `ORBITA_DEV_ALLOW_PRIVATE_TARGETS=true` is for development only and still requires per-action local-target consent.

Ollama and OpenAI-compatible/Anthropic/Gemini keys are optional and used only for configured provider connection tests; Orbita does not download models or run AI inference. Email credentials are not used because outreach and support replies remain drafts and are never sent.

## Implemented scope

- Shared Zod authentication schemas and role helpers.
- SQLite persistence and ordered SQL migrations for users, workspaces, memberships, sessions, settings, audit records, projects, tasks, agents, memories, approvals, leads, and tickets.
- Password hashing with Node.js `scrypt`, hashed opaque session tokens, signed HttpOnly cookies, request rate limiting, and role-check helper.
- Workspace-isolated APIs for projects/tasks, agent configuration, memory records, approval requests, provenance-tracked manual leads, and support-ticket status.
- Dynamic concatenation of the six Markdown skills into a workspace agent's reviewable runtime prompt. No model/provider or tool executor is enabled.
- Human-reviewed outreach and ticket reply drafts, editable/rejectable through Needs You; approvals never send email or publish replies. File rename/move/delete and snapshot restore require board approval and are audited.
- Lead scoring, CSV import with row-level provenance, suppression/opt-out enforcement, and a public website health audit that rejects private, loopback, link-local, and reserved DNS/IP targets and revalidates redirects.
- Kanban and list task views; persistent support SLA deadlines and workspace-scoped canned replies.
- Markdown documents with version history, reading metadata/highlights, and weekly Markdown/HTML reports aggregating completed tasks, resolved tickets, and milestones.
- Workspace-isolated file upload, preview, download, rename, move, and delete. Storage keys are generated; rename/move/delete require approval; virtual folder paths are metadata and never filesystem paths.
- Local PDF metadata inspection, text extraction, merge, split, and rotation using `pdf-lib` and `pdfjs-dist`; source files remain unchanged and generated PDFs are saved in the Vault.
- AES-256-GCM encrypted workspace snapshots of records and uploaded files with SHA-256 checksum verification and workspace-name confirmation. Restore requires a separate approval and replaces only the selected workspace's records/files; audit and approval history is retained. Configure a 32-byte hexadecimal `BACKUP_ENCRYPTION_KEY`.
- Dev Studio collections, environments and encrypted secret variables, saved HTTP requests, bounded request execution, cURL import/export, and searchable code/config snippets. Requests pin DNS-resolved IPs, check redirects, restrict ports and response sizes, redact stored secrets from runner output, and require exact-host allowlisting for public destinations.
- Manual service health checks with persisted history; CPU, RAM, uptime and available disk metrics; and configured Ollama/OpenAI-compatible/Anthropic/Gemini connection tests. Provider keys remain server-side; Orbita never downloads models.
- Workspace-scoped notification apps with one-time bearer tokens stored as hashes, priority notifications, delivery logs, and optional HTTPS webhook forwarding gated by Needs You approval and outbound host checks. The CLI supports `orbita notify <message>`, `orbita status`, and `orbita scan <url>`.
- Local Vault-backed media entries with authenticated byte-range streaming for supported images/audio/video, plus generated standalone HTML/Markdown project and weekly-brag showcases.
- Local heuristic phishing URL/message risk analysis with persisted history, editable IP/user-agent block rules with Nginx/Caddy exports, and a manually checked device registry. All outward checks share SSRF protections; LAN checks need explicit per-device approval and the local-dev flag.
- Forward-only SQLite migration `0005_phase4.sql`; Phase 4 workspace records are included in encrypted snapshots and workspace restore.
- Responsive web shell for those workflows, account access, theme persistence, and a keyboard command palette.
- `orbita init`, `orbita status`, `orbita notify <message>`, and `orbita scan <url>` CLI commands.

## Current limitations and Phase 5 readiness

- Phase 5 adds Docker packaging and release/run documentation. Keep repeating the full typecheck, production build, and test suite as deployment configuration evolves; broader integration/load testing remains a future hardening task.
- Agent prompts dynamically load selected skills, but agent model/tool execution and scheduled workflow execution are not implemented; task-completion workflows only create approval proposals.
- Email outreach and support replies remain drafts even after approval; Orbita has no external message sender. File operations and workspace restore do execute locally after approval.
- Outbound Dev Studio calls, health checks, and provider connection tests are manual and limited to exact `ORBITA_HTTP_ALLOWED_HOSTS` entries. Public destinations use standard ports; custom ports are available only for private targets with the server flag and per-request consent enabled. The API Lab is not a general-purpose scanner. Webhooks additionally require HTTPS and human approval.
- Phishing scores are explainable heuristics, not a threat-intelligence verdict. Scans do not fetch submitted URLs. Nginx/Caddy output is generated for operator review and is never applied automatically.
- Notifications are local persisted records; a configured webhook is the only external delivery adapter. CLI notifications require an app token; CLI scan history requires `ORBITA_SESSION_COOKIE` copied from an authenticated Orbita browser session. `ORBITA_API_URL` defaults to `http://127.0.0.1:3001`. Keep token and cookie values private.
- Device checks are manual HTTP GET probes and do not discover devices automatically. Local host metrics depend on operating-system support for disk statistics.
- Local media streams the original uploaded file; there is no transcoding, thumbnail generation, or external CDN. Media previews are workspace-authenticated and byte-range capable.
- Secret environment variables are encrypted using a key derived from `SESSION_SECRET`; preserve the same session secret across restarts or encrypted environment values cannot be decrypted.
- File Vault folders are virtual metadata; moving a file changes its workspace folder label without moving the generated storage object. Preview is limited to safe image, PDF, plain-text, and CSV types.
- Workspace backups include Orbita records and Vault file bytes, not arbitrary external directories. Legacy whole-database `OBK1` snapshots can still be checksum/decryption-verified but are not restorable through the workspace restore flow.
- Reading remains metadata/highlights only; EPUB parsing is not implemented.
- SQLite uses a local WebAssembly runtime, avoiding native build tools and external services on first install.
