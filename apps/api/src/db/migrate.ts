import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import { withTransaction } from "./pool.js";

export const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../migrations");

const FILE_PATTERN = /^(\d{3})_[a-z0-9_]+\.sql$/;
// Arbitrary constant key so two concurrent runners never migrate at the same time.
const ADVISORY_LOCK_KEY = 4_242_001;

export interface MigrationFile {
  version: string;
  name: string;
  sql: string;
  sha256: string;
}

export interface MigrateResult {
  applied: string[];
  alreadyApplied: string[];
}

export async function loadMigrationFiles(dir = MIGRATIONS_DIR): Promise<MigrationFile[]> {
  const names = (await readdir(dir)).filter((n) => n.endsWith(".sql")).sort();
  const files: MigrationFile[] = [];
  for (const name of names) {
    const match = FILE_PATTERN.exec(name);
    if (!match) throw new Error(`Migration file name must look like 001_name.sql: ${name}`);
    const sql = await readFile(path.join(dir, name), "utf8");
    files.push({ version: match[1], name, sql, sha256: createHash("sha256").update(sql).digest("hex") });
  }
  const versions = files.map((f) => f.version);
  const duplicate = versions.find((v, i) => versions.indexOf(v) !== i);
  if (duplicate) throw new Error(`Duplicate migration version ${duplicate}`);
  return files;
}

/**
 * Applies pending migrations in version order, each in its own transaction.
 * Refuses to run if an already-applied file has changed: fixes go in a new migration.
 */
export async function migrate(pool: pg.Pool, dir = MIGRATIONS_DIR): Promise<MigrateResult> {
  const files = await loadMigrationFiles(dir);
  const lock = await pool.connect();
  try {
    await lock.query("SELECT pg_advisory_lock($1)", [ADVISORY_LOCK_KEY]);
    await lock.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version    text PRIMARY KEY,
      name       text NOT NULL,
      sha256     text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const { rows } = await lock.query<{ version: string; name: string; sha256: string }>(
      "SELECT version, name, sha256 FROM schema_migrations",
    );
    const applied = new Map(rows.map((r) => [r.version, r]));

    for (const known of applied.values()) {
      const file = files.find((f) => f.version === known.version);
      if (!file) throw new Error(`Migration ${known.name} is recorded as applied but its file is missing`);
      if (file.sha256 !== known.sha256) {
        throw new Error(`Migration ${file.name} was changed after it was applied; add a new migration instead`);
      }
    }

    const result: MigrateResult = { applied: [], alreadyApplied: [] };
    for (const file of files) {
      if (applied.has(file.version)) {
        result.alreadyApplied.push(file.name);
        continue;
      }
      await withTransaction(pool, async (client) => {
        await client.query(file.sql);
        await client.query("INSERT INTO schema_migrations (version, name, sha256) VALUES ($1, $2, $3)", [
          file.version,
          file.name,
          file.sha256,
        ]);
      });
      result.applied.push(file.name);
    }
    return result;
  } finally {
    await lock.query("SELECT pg_advisory_unlock($1)", [ADVISORY_LOCK_KEY]).catch(() => {});
    lock.release();
  }
}
