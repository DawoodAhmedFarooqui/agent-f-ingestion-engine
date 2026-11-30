import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { migrate } from "../src/db/migrate.js";
import { withTransaction } from "../src/db/pool.js";
import { createTestPool, resetSchema } from "./helpers/db.js";

let pool: pg.Pool;
const SHA_A = "a".repeat(64);

async function insertRun(): Promise<number> {
  const { rows } = await pool.query("INSERT INTO import_run (command) VALUES ('test') RETURNING id");
  return Number(rows[0].id);
}

async function insertFile(runId: number, sha = SHA_A): Promise<number> {
  const { rows } = await pool.query(
    `INSERT INTO source_file (sha256, file_name, file_kind, byte_size, encoding, first_import_run_id)
     VALUES ($1, 'invoices.csv', 'invoices', 10, 'utf-8', $2) RETURNING id`,
    [sha, runId],
  );
  return Number(rows[0].id);
}

async function insertIssue(runId: number, fingerprint = "fp-1"): Promise<number> {
  const { rows } = await pool.query(
    `INSERT INTO issue (fingerprint, rule_id, severity, entity_type, entity_key, message,
                        first_seen_run_id, last_seen_run_id)
     VALUES ($1, 'TEST_RULE', 'warning', 'invoice', 'RE-1', 'test', $2, $2) RETURNING id`,
    [fingerprint, runId],
  );
  return Number(rows[0].id);
}

beforeAll(async () => {
  pool = await createTestPool();
});
beforeEach(async () => {
  await resetSchema(pool);
  await migrate(pool);
});
afterAll(async () => {
  await pool.end();
});

describe("lineage tables", () => {
  it("rejects loading the same file content twice (unique sha256)", async () => {
    const run = await insertRun();
    await insertFile(run);
    await expect(insertFile(run)).rejects.toThrow(/duplicate key/);
  });

  it("rejects duplicate row numbers within one file", async () => {
    const file = await insertFile(await insertRun());
    await pool.query("INSERT INTO source_row (source_file_id, row_number, raw_text) VALUES ($1, 1, 'a')", [file]);
    await expect(
      pool.query("INSERT INTO source_row (source_file_id, row_number, raw_text) VALUES ($1, 1, 'b')", [file]),
    ).rejects.toThrow(/duplicate key/);
  });

  it("does not allow source rows or files to be changed or deleted", async () => {
    const file = await insertFile(await insertRun());
    await pool.query("INSERT INTO source_row (source_file_id, row_number, raw_text) VALUES ($1, 1, 'a')", [file]);
    await expect(pool.query("UPDATE source_row SET raw_text = 'b'")).rejects.toThrow(/immutable/);
    await expect(pool.query("DELETE FROM source_row")).rejects.toThrow(/immutable/);
    await expect(pool.query("UPDATE source_file SET file_name = 'x'")).rejects.toThrow(/immutable/);
    await expect(pool.query("DELETE FROM source_file")).rejects.toThrow(/immutable/);
  });

  it("requires finished_at exactly when a run is no longer running", async () => {
    await expect(pool.query("INSERT INTO import_run (command, status) VALUES ('x', 'succeeded')")).rejects.toThrow(
      /check constraint/,
    );
    const run = await insertRun();
    await pool.query("UPDATE import_run SET status = 'failed', finished_at = now(), error = 'boom' WHERE id = $1", [
      run,
    ]);
  });
});

describe("issues and decisions", () => {
  it("keeps one issue per fingerprint", async () => {
    const run = await insertRun();
    await insertIssue(run, "same");
    await expect(insertIssue(run, "same")).rejects.toThrow(/duplicate key/);
  });

  it("allows only one active decision per issue, and a new one after withdrawal", async () => {
    const issue = await insertIssue(await insertRun());
    const decide = () =>
      pool.query(
        `INSERT INTO decision (issue_id, decision_type, reason, decided_by)
         VALUES ($1, 'accept', 'ok', 'finance lead') RETURNING id`,
        [issue],
      );
    const first = await decide();
    await expect(decide()).rejects.toThrow(/duplicate key/);
    await pool.query(
      `UPDATE decision SET withdrawn_at = now(), withdrawn_by = 'finance lead', withdrawn_reason = 'changed mind'
       WHERE id = $1`,
      [first.rows[0].id],
    );
    await decide();
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM decision WHERE issue_id = $1", [issue]);
    expect(rows[0].n).toBe(2);
  });

  it("requires who and why when a decision is withdrawn", async () => {
    const issue = await insertIssue(await insertRun());
    const { rows } = await pool.query(
      "INSERT INTO decision (issue_id, decision_type, reason, decided_by) VALUES ($1, 'accept', 'ok', 'fl') RETURNING id",
      [issue],
    );
    await expect(pool.query("UPDATE decision SET withdrawn_at = now() WHERE id = $1", [rows[0].id])).rejects.toThrow(
      /check constraint/,
    );
  });
});

describe("withTransaction", () => {
  it("commits when the callback succeeds", async () => {
    await withTransaction(pool, (c) => c.query("INSERT INTO import_run (command) VALUES ('committed')"));
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM import_run");
    expect(rows[0].n).toBe(1);
  });

  it("rolls back everything when the callback throws", async () => {
    await expect(
      withTransaction(pool, async (c) => {
        await c.query("INSERT INTO import_run (command) VALUES ('rolled back')");
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM import_run");
    expect(rows[0].n).toBe(0);
  });
});
