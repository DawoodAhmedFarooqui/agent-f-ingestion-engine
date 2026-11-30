import { cp, mkdtemp, rm, writeFile, appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrationFiles, migrate, MIGRATIONS_DIR } from "../src/db/migrate.js";
import { createTestPool, resetSchema } from "./helpers/db.js";

let pool: pg.Pool;
let tempDirs: string[] = [];

async function copyOfMigrations(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "migrations-"));
  tempDirs.push(dir);
  await cp(MIGRATIONS_DIR, dir, { recursive: true });
  return dir;
}

async function tableExists(name: string): Promise<boolean> {
  const { rows } = await pool.query("SELECT to_regclass($1) IS NOT NULL AS exists", [`public.${name}`]);
  return rows[0].exists;
}

beforeAll(async () => {
  pool = await createTestPool();
});
beforeEach(async () => {
  await resetSchema(pool);
});
afterAll(async () => {
  await Promise.all(tempDirs.map((d) => rm(d, { recursive: true, force: true })));
  await pool.end();
});

describe("migrate", () => {
  it("applies all migrations to an empty database", async () => {
    const result = await migrate(pool);
    expect(result.applied).toEqual(["001_lineage_issues_decisions.sql"]);
    for (const t of ["import_run", "source_file", "source_row", "issue", "issue_source_row", "decision"]) {
      expect(await tableExists(t), t).toBe(true);
    }
  });

  it("is a no-op when run again", async () => {
    await migrate(pool);
    const second = await migrate(pool);
    expect(second.applied).toEqual([]);
    expect(second.alreadyApplied).toEqual(["001_lineage_issues_decisions.sql"]);
  });

  it("refuses to run when an applied migration file was changed", async () => {
    const dir = await copyOfMigrations();
    await migrate(pool, dir);
    await appendFile(path.join(dir, "001_lineage_issues_decisions.sql"), "\n-- edited later\n");
    await expect(migrate(pool, dir)).rejects.toThrow(/changed after it was applied/);
  });

  it("rolls back a failing migration completely and records nothing for it", async () => {
    const dir = await copyOfMigrations();
    await writeFile(
      path.join(dir, "002_broken.sql"),
      "CREATE TABLE half_done (id int);\nTHIS IS NOT SQL;\n",
    );
    await expect(migrate(pool, dir)).rejects.toThrow();
    expect(await tableExists("half_done")).toBe(false);
    const { rows } = await pool.query("SELECT version FROM schema_migrations ORDER BY version");
    expect(rows.map((r) => r.version)).toEqual(["001"]);
  });

  it("rejects badly named migration files", async () => {
    const dir = await copyOfMigrations();
    await writeFile(path.join(dir, "2_no_padding.sql"), "SELECT 1;");
    await expect(loadMigrationFiles(dir)).rejects.toThrow(/must look like 001_name.sql/);
  });
});
