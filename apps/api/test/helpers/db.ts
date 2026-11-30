import pg from "pg";

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://ingest:ingest@localhost:55432/ingest_test";

/** Creates the test database if missing and returns a pool for it. */
export async function createTestPool(): Promise<pg.Pool> {
  const url = new URL(TEST_DATABASE_URL);
  const dbName = url.pathname.slice(1);
  if (!dbName.endsWith("_test")) {
    throw new Error(`Refusing to use "${dbName}" for tests: the database name must end in _test`);
  }
  const adminUrl = new URL(TEST_DATABASE_URL);
  adminUrl.pathname = "/postgres";
  const admin = new pg.Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  try {
    const { rowCount } = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
    if (!rowCount) await admin.query(`CREATE DATABASE "${dbName}"`);
  } finally {
    await admin.end();
  }
  return new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 5 });
}

/** Drops everything in the test database so each test starts from an empty schema. */
export async function resetSchema(pool: pg.Pool): Promise<void> {
  const { rows } = await pool.query<{ db: string }>("SELECT current_database() AS db");
  if (!rows[0].db.endsWith("_test")) throw new Error(`Refusing to reset non-test database ${rows[0].db}`);
  await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
}
