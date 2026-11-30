import pg from "pg";

/** Matches docker-compose.yml (host port 55432) so a fresh checkout works without a .env file. */
export const DEFAULT_DATABASE_URL = "postgres://ingest:ingest@localhost:55432/ingest";

export function createPool(connectionString = process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL): pg.Pool {
  return new pg.Pool({ connectionString, max: 5 });
}

/**
 * Runs fn inside one transaction on one connection. Commits if fn resolves,
 * rolls back and rethrows if it throws. The connection is always released.
 */
export async function withTransaction<T>(
  pool: pg.Pool,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
      /* keep the original error; the connection is discarded below */
    });
    throw err;
  } finally {
    client.release();
  }
}
