import initSqlJs, { type Database as SqlJsDatabase } from "sql.js";
import { drizzle } from "drizzle-orm/sql-js";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import * as schema from "./schema.js";

export * from "./schema.js";

dotenv.config({ path: resolve(dirname(fileURLToPath(import.meta.url)), "../../../.env") });

type SqlParameter = string | number | null | Uint8Array;
type SqlRow = Record<string, unknown>;

interface LocalSqlite {
  exec(sql: string): void;
  pragma(statement: string): void;
  prepare(sql: string): {
    get(...parameters: SqlParameter[]): SqlRow | undefined;
    all(...parameters: SqlParameter[]): SqlRow[];
    run(...parameters: SqlParameter[]): void;
  };
  transaction<TArgs extends unknown[], TResult>(callback: (...args: TArgs) => TResult): (...args: TArgs) => TResult;
  close(): void;
}

function findWorkspaceRoot(start: string): string {
  let directory = resolve(start);
  while (true) {
    if (existsSync(resolve(directory, "pnpm-workspace.yaml"))) return directory;
    const parent = dirname(directory);
    if (parent === directory) return start;
    directory = parent;
  }
}

export function databasePathFromUrl(databaseUrl = process.env.DATABASE_URL ?? "file:./data/orbita.db"): string {
  if (!databaseUrl.startsWith("file:")) {
    throw new Error("Only SQLite file: DATABASE_URL values are supported in this phase.");
  }
  const filePath = databaseUrl.slice("file:".length);
  if (!filePath) {
    throw new Error("DATABASE_URL must include a SQLite file path.");
  }
  return isAbsolute(filePath) ? filePath : resolve(findWorkspaceRoot(process.cwd()), filePath);
}

export async function openDatabase(databaseUrl?: string) {
  const path = databasePathFromUrl(databaseUrl);
  mkdirSync(dirname(path), { recursive: true });

  const require = createRequire(import.meta.url);
  const wasmPath = resolve(dirname(require.resolve("sql.js")), "sql-wasm.wasm");
  const SQL = await initSqlJs({ locateFile: () => wasmPath });
  const sqlite = new SQL.Database(existsSync(path) ? new Uint8Array(readFileSync(path)) : undefined);
  let transactionDepth = 0;

  const flush = () => {
    if (transactionDepth === 0) writeFileSync(path, Buffer.from(sqlite.export()));
  };
  const adapter: LocalSqlite = {
    exec(sql) {
      sqlite.exec(sql);
      flush();
    },
    pragma(statement) {
      if (statement.toLowerCase().includes("journal_mode")) return;
      sqlite.exec(`PRAGMA ${statement}`);
    },
    prepare(sql) {
      const withStatement = <T>(parameters: SqlParameter[], action: (statement: ReturnType<SqlJsDatabase["prepare"]>) => T) => {
        const statement = sqlite.prepare(sql);
        try {
          statement.bind(parameters);
          return action(statement);
        } finally {
          statement.free();
        }
      };
      return {
        get: (...parameters) => withStatement(parameters, (statement) =>
          statement.step() ? statement.getAsObject() as SqlRow : undefined
        ),
        all: (...parameters) => withStatement(parameters, (statement) => {
          const rows: SqlRow[] = [];
          while (statement.step()) rows.push(statement.getAsObject() as SqlRow);
          return rows;
        }),
        run: (...parameters) => {
          withStatement(parameters, (statement) => statement.run());
          flush();
        }
      };
    },
    transaction<TArgs extends unknown[], TResult>(callback: (...args: TArgs) => TResult) {
      return (...args: TArgs) => {
        const isOuterTransaction = transactionDepth === 0;
        if (isOuterTransaction) sqlite.run("BEGIN");
        transactionDepth += 1;
        let result: TResult;
        try {
          result = callback(...args);
        } catch (error) {
          transactionDepth -= 1;
          if (isOuterTransaction) {
            sqlite.run("ROLLBACK");
            flush();
          }
          throw error;
        }
        transactionDepth -= 1;
        if (isOuterTransaction) {
          sqlite.run("COMMIT");
          flush();
        }
        return result;
      };
    },
    close() {
      flush();
      sqlite.close();
    }
  };

  adapter.pragma("foreign_keys = ON");
  adapter.exec("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY NOT NULL, applied_at INTEGER NOT NULL)");
  const migrationDirectory = fileURLToPath(new URL("../migrations/", import.meta.url));
  const applied = new Set(
    adapter.prepare("SELECT name FROM schema_migrations").all().map((row) => String(row.name))
  );
  const applyMigration = adapter.transaction((name: string, sql: string) => {
    adapter.exec(sql);
    adapter.prepare("INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)").run(name, Date.now());
  });
  for (const name of readdirSync(migrationDirectory).filter((entry) => entry.endsWith(".sql")).sort()) {
    if (!applied.has(name)) {
      applyMigration(name, readFileSync(resolve(migrationDirectory, name), "utf8"));
    }
  }

  return { sqlite: adapter, db: drizzle(sqlite, { schema }) };
}
