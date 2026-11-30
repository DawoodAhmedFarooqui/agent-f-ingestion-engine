/**
 * Command-line entry point for loading export files.
 *
 *   npm run ingest -- export/partners.csv export/invoices.csv ...   (files)
 *   npm run ingest -- export                                        (every export file in a directory)
 *
 * Exit code 0 when the run succeeded (even if some rows could not be read: those become issues),
 * 1 when nothing was loaded.
 */
import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "../app.module.js";
import { IngestionFailedError, IngestionService } from "../ingestion/ingestion.service.js";
import { formatRunSummary } from "../ingestion/run-summary.js";
import { InputError, resolveInputFiles } from "../ingestion/source-files.js";

const USAGE = "Usage: npm run ingest -- <file or directory> [...]";

async function main(args: string[]): Promise<number> {
  if (args.length === 0 || args.includes("--help")) {
    console.error(USAGE);
    return args.includes("--help") ? 0 : 1;
  }
  // npm workspace scripts run inside apps/api; INIT_CWD is where the user typed the command.
  const baseDir = process.env.INIT_CWD ?? process.cwd();

  let files;
  try {
    files = await resolveInputFiles(args, baseDir);
  } catch (err) {
    if (!(err instanceof InputError)) throw err;
    console.error(`Nothing was loaded: ${err.message}\n${USAGE}`);
    return 1;
  }

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ["error", "warn"] });
  try {
    const summary = await app.get(IngestionService).ingest(files, `ingest ${args.join(" ")}`);
    console.log(formatRunSummary(summary));
    return 0;
  } catch (err) {
    if (!(err instanceof IngestionFailedError)) throw err;
    console.error(`Import run #${err.runId} failed. Nothing from this run was loaded.\n  Reason: ${err.message}`);
    return 1;
  } finally {
    await app.close();
  }
}

process.exitCode = await main(process.argv.slice(2));
