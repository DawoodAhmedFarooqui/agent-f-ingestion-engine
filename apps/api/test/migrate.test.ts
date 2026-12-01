/**
 * Prisma Migrate replaces the plain-SQL runner from S1. These tests keep the guarantees the S1
 * runner tests covered (apply to empty DB, idempotent re-run, failed migration leaves nothing
 * behind, edited migrations are refused) and add drift checks against schema.prisma.
 */
import { appendFile, cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findChangedMigrations, MIGRATIONS_DIR } from "../src/prisma/verify-migrations.js";
import {
  API_DIR,
  ensureTestDatabase,
  freshMigratedTestDatabase,
  prismaCli,
  resetTestDatabase,
  TEST_DATABASE_URL,
  testPgClient,
} from "./helpers/db.js";

const tempDirs: string[] = [];

/** A private copy of the migrations plus a Prisma config pointing at it and at the test DB. */
async function migrationsCopy(): Promise<{ dir: string; config: string }> {
  const root = await mkdtemp(path.join(tmpdir(), "prisma-migrations-"));
  tempDirs.push(root);
  const dir = path.join(root, "migrations");
  await cp(MIGRATIONS_DIR, dir, { recursive: true });
  const config = path.join(root, "prisma.config.mjs");
  await writeFile(
    config,
    `export default ${JSON.stringify({
      schema: path.join(API_DIR, "prisma/schema.prisma"),
      migrations: { path: dir },
      datasource: { url: TEST_DATABASE_URL },
    })};\n`,
  );
  return { dir, config };
}

async function query<T = Record<string, unknown>>(sql: string): Promise<T[]> {
  const client = await testPgClient();
  try {
    return (await client.query(sql)).rows as T[];
  } finally {
    await client.end();
  }
}

beforeAll(ensureTestDatabase);
afterAll(async () => {
  await Promise.all(tempDirs.map((d) => rm(d, { recursive: true, force: true })));
  await freshMigratedTestDatabase(); // leave a clean, migrated database for other test files
});

describe("prisma migrations", () => {
  it("apply to an empty database and create every table", async () => {
    await resetTestDatabase();
    const { status, output } = prismaCli(["migrate", "deploy"]);
    expect(status, output).toBe(0);
    const tables = await query<{ t: string }>(
      "SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY 1",
    );
    expect(tables.map((r) => r.t)).toEqual([
      "_prisma_migrations", "decision", "import_run", "issue", "issue_source_row", "journal_entry", "journal_line",
      "source_file", "source_row",
      "stg_account", "stg_bank_statement", "stg_bank_transaction", "stg_fx_rate", "stg_invoice", "stg_partner",
    ]);
  });

  it("are a no-op when deployed again", () => {
    const { status, output } = prismaCli(["migrate", "deploy"]);
    expect(status, output).toBe(0);
    expect(output).toMatch(/No pending migrations/);
  });

  it("match schema.prisma exactly (no drift in either direction)", () => {
    const dbVsSchema = prismaCli(["migrate", "diff", "--from-config-datasource", "--to-schema", "prisma/schema.prisma", "--exit-code"]);
    expect(dbVsSchema.status, dbVsSchema.output).toBe(0);
    const migrationsVsSchema = prismaCli(["migrate", "diff", "--from-migrations", "prisma/migrations", "--to-schema", "prisma/schema.prisma", "--exit-code"]);
    expect(migrationsVsSchema.status, migrationsVsSchema.output).toBe(0);
  });

  it("keep the rules that only exist in SQL: triggers, CHECKs and the partial unique index", async () => {
    const triggers = await query<{ n: string }>("SELECT tgname AS n FROM pg_trigger WHERE NOT tgisinternal ORDER BY 1");
    expect(triggers.map((r) => r.n)).toEqual([
      "journal_entry_balanced", "journal_entry_immutable", "journal_line_balanced", "journal_line_immutable",
      "source_file_immutable", "source_row_immutable", "stg_account_immutable", "stg_bank_statement_immutable",
      "stg_bank_transaction_immutable", "stg_fx_rate_immutable", "stg_invoice_immutable", "stg_partner_immutable",
    ]);
    const checks = await query<{ n: string }>(
      `SELECT conname AS n FROM pg_constraint c JOIN pg_namespace s ON s.oid = c.connamespace
       WHERE contype = 'c' AND nspname = 'public' ORDER BY 1`,
    );
    expect(checks.map((r) => r.n)).toEqual([
      "decision_check", "decision_check1", "import_run_check", "import_run_status_check", "issue_severity_check",
      "journal_entry_reversal_check", "journal_entry_type_check", "journal_line_amount_check", "journal_line_line_no_check",
      "source_file_byte_size_check", "source_file_file_kind_check", "source_file_sha256_check",
      "source_row_row_number_check",
    ]);
    const [idx] = await query<{ def: string }>(
      "SELECT indexdef AS def FROM pg_indexes WHERE indexname = 'decision_one_active_per_issue'",
    );
    expect(idx.def).toMatch(/UNIQUE INDEX .* \(issue_id\) WHERE \(withdrawn_at IS NULL\)/);
  });

  it("roll back a failing migration completely and block further deploys until resolved", async () => {
    await resetTestDatabase();
    const { dir, config } = await migrationsCopy();
    await cp(path.join(dir, "1_drop_legacy_schema_migrations"), path.join(dir, "2_broken"), { recursive: true });
    await writeFile(path.join(dir, "2_broken/migration.sql"), "CREATE TABLE half_done (id int);\nTHIS IS NOT SQL;\n");

    const first = prismaCli(["migrate", "deploy", "--config", config]);
    expect(first.status).not.toBe(0);
    expect(first.output).toMatch(/P3018/);
    const [left] = await query<{ exists: boolean }>("SELECT to_regclass('half_done') IS NOT NULL AS exists");
    expect(left.exists).toBe(false);

    const second = prismaCli(["migrate", "deploy", "--config", config]);
    expect(second.status).not.toBe(0);
    expect(second.output).toMatch(/P3009/);
  });

  it("refuse (via verify-migrations) an applied migration that was edited or deleted", async () => {
    await resetTestDatabase();
    const { dir, config } = await migrationsCopy();
    expect(prismaCli(["migrate", "deploy", "--config", config]).status).toBe(0);
    const client = await testPgClient();
    try {
      expect(await findChangedMigrations(client, dir)).toEqual([]);
      await appendFile(path.join(dir, "0_init/migration.sql"), "\n-- edited later\n");
      await rm(path.join(dir, "1_drop_legacy_schema_migrations"), { recursive: true });
      expect(await findChangedMigrations(client, dir)).toEqual([
        "0_init: migration.sql was changed after it was applied; add a new migration instead",
        "1_drop_legacy_schema_migrations: applied to the database but its migration.sql is missing",
      ]);
    } finally {
      await client.end();
    }
  });

  it("verify-migrations passes on a clean database with nothing applied", async () => {
    await resetTestDatabase();
    const client = await testPgClient();
    try {
      expect(await findChangedMigrations(client)).toEqual([]);
    } finally {
      await client.end();
    }
  });
});
