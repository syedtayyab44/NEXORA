# Architecture decisions

## Local persistence

The default database is a SQLite file backed by `sql.js` (WebAssembly). This avoids requiring native compilation tools on first install, including on Windows/Node versions without a prebuilt `better-sqlite3` binary. Drizzle schemas describe the database; ordered SQL migrations are applied at startup and tracked in `schema_migrations`.

The current adapter is SQLite-only. PostgreSQL and S3-compatible storage are not implemented.

## Authentication and workspace boundaries

Passwords use Node.js `scrypt`. Sessions use random opaque tokens; only SHA-256 token hashes are persisted. Cookies are signed, HttpOnly, SameSite=Lax, and Secure in production. Every user-owned API query includes the active workspace ID.

## Human approval

Approval review records a one-time approved/rejected decision. Outreach and ticket replies remain drafts and are never sent. File rename/move/delete requests and workspace restores are executed locally only after a pending approval is reviewed; each request and execution is audited. Restore also requires the exact workspace name and validates the encrypted snapshot checksum and GCM tag.

Task-completion workflows can only create a pending approval item. Agent configuration and skill loading are available, but agents do not execute tools or call language models.

## File storage and backups

Uploads use generated storage keys rather than user-provided paths and are limited to 25 MB. Every file operation verifies workspace scope and the stored key; preview uses a restrictive CSP and a fixed content-type allowlist. Folder paths are virtual metadata only.

Workspace snapshots use AES-256-GCM and a user-managed 32-byte hexadecimal `BACKUP_ENCRYPTION_KEY`; the stored ciphertext also has a SHA-256 integrity checksum. Snapshots include workspace records and Vault file bytes, and restore never replaces account/session or other workspace data. The key is never generated or stored by the application. Backup retention and selected external-directory snapshots are not implemented. Legacy whole-database snapshots are verifiable but not restorable.

## Content rendering and external requests

Markdown is stored and served as text; the current UI does not render raw HTML. Lead website health audits accept public HTTP(S) targets only, pin requests to validated DNS results, reject private/reserved addresses, and revalidate redirects. They are bounded health checks, not a vulnerability scanner. There is no outreach sender, API request executor, or autonomous browser/tool agent in the current implementation.
