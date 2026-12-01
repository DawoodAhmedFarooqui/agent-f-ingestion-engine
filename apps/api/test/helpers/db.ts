import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../../src/generated/prisma/client.js";

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://ingest:ingest@localhost:55432/ingest_test";
export const API_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PRISMA_CLI = createRequire(import.meta.url).resolve("prisma/build/index.js");

function assertTestDatabase(url: string): string {
  const dbName = new URL(url).pathname.slice(1);
  if (!dbName.endsWith("_test")) {
    throw new Error(`Refusing to use "${dbName}" for tests: the database name must end in _test`);
  }
  return dbName;
}

/** Runs the Prisma CLI against the test database (never the development database). */
export function prismaCli(args: string[]): { status: number; output: string } {
  assertTestDatabase(TEST_DATABASE_URL);
  const r = spawnSync(process.execPath, [PRISMA_CLI, ...args], {
    cwd: API_DIR,
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL, PRISMA_HIDE_UPDATE_MESSAGE: "1" },
    encoding: "utf8",
  });
  return { status: r.status ?? -1, output: `${r.stdout}${r.stderr}` };
}

/** Shadow database Prisma uses to replay migrations in `migrate diff` (drift tests). */
const SHADOW_DATABASE_URL = process.env.SHADOW_DATABASE_URL ?? "postgres://ingest:ingest@localhost:55432/ingest_shadow";

async function createDatabaseIfMissing(url: string): Promise<void> {
  const dbName = new URL(url).pathname.slice(1);
  const adminUrl = new URL(url);
  adminUrl.pathname = "/postgres";
  const admin = new pg.Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  try {
    const { rowCount } = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
    if (!rowCount) await admin.query(`CREATE DATABASE "${dbName.replace(/"/g, "")}"`);
  } finally {
    await admin.end();
  }
}

/**
 * Creates the test database, and Prisma's shadow database, if missing. On a clean machine neither
 * exists; the shadow database was once created by hand in development, which hid this (found by the
 * clean-checkout run, D-037).
 */
export async function ensureTestDatabase(): Promise<void> {
  assertTestDatabase(TEST_DATABASE_URL);
  await createDatabaseIfMissing(TEST_DATABASE_URL);
  await createDatabaseIfMissing(SHADOW_DATABASE_URL);
}

/** A plain pg client on the test database, for catalog queries and raw checks. */
export async function testPgClient(): Promise<pg.Client> {
  assertTestDatabase(TEST_DATABASE_URL);
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  return client;
}

/** Drops everything in the test database. */
export async function resetTestDatabase(): Promise<void> {
  await ensureTestDatabase();
  const client = await testPgClient();
  try {
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  } finally {
    await client.end();
  }
}

/** Empty test database with all Prisma migrations applied. */
export async function freshMigratedTestDatabase(): Promise<void> {
  await resetTestDatabase();
  const { status, output } = prismaCli(["migrate", "deploy"]);
  if (status !== 0) throw new Error(`prisma migrate deploy failed:\n${output}`);
}

export function createTestPrisma(): PrismaClient {
  assertTestDatabase(TEST_DATABASE_URL);
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: TEST_DATABASE_URL }) });
}
