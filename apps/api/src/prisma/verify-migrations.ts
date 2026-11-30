/**
 * Guard that `prisma migrate deploy` does not provide: it refuses to continue when a migration that
 * is already applied to the target database has since been edited or deleted. (Prisma only checks
 * this in `migrate dev`.) Prisma stores the sha256 of each applied migration.sql in
 * _prisma_migrations.checksum, so the check is a straight comparison.
 *
 * Run as a script before every deploy: `npm run migrate`.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { loadConfig } from "../config.js";

export const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../prisma/migrations");

export async function findChangedMigrations(client: pg.ClientBase, migrationsDir = MIGRATIONS_DIR): Promise<string[]> {
  const { rows: exists } = await client.query("SELECT to_regclass('_prisma_migrations') IS NOT NULL AS ok");
  if (!exists[0].ok) return []; // clean database: nothing applied yet
  const { rows } = await client.query<{ migration_name: string; checksum: string }>(
    "SELECT migration_name, checksum FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL",
  );
  const problems: string[] = [];
  for (const { migration_name, checksum } of rows) {
    let sql: Buffer;
    try {
      sql = await readFile(path.join(migrationsDir, migration_name, "migration.sql"));
    } catch {
      problems.push(`${migration_name}: applied to the database but its migration.sql is missing`);
      continue;
    }
    const actual = createHash("sha256").update(sql).digest("hex");
    if (actual !== checksum) {
      problems.push(`${migration_name}: migration.sql was changed after it was applied; add a new migration instead`);
    }
  }
  return problems.sort();
}

// Script entry point (`tsx src/prisma/verify-migrations.ts`).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const client = new pg.Client({ connectionString: loadConfig().databaseUrl });
  await client.connect();
  try {
    const problems = await findChangedMigrations(client);
    if (problems.length) {
      console.error(`Refusing to migrate:\n  ${problems.join("\n  ")}`);
      process.exitCode = 1;
    } else {
      console.log("Applied migrations match their files.");
    }
  } finally {
    await client.end();
  }
}
