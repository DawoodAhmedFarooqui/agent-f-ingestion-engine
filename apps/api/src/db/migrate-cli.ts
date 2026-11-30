import { createPool } from "./pool.js";
import { migrate } from "./migrate.js";

const pool = createPool();
try {
  const { applied, alreadyApplied } = await migrate(pool);
  console.log(`Migrations: ${applied.length} applied, ${alreadyApplied.length} already applied.`);
  for (const name of applied) console.log(`  applied ${name}`);
} catch (err) {
  console.error(`Migration failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
