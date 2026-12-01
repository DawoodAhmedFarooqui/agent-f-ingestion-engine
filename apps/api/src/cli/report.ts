/**
 *   npm run report                                  summary and self-checks in the terminal
 *   npm run report -- --results docs/results.md     write the results document (no personal data)
 *   npm run report -- --csv reports                 write full lists as CSV (contains names: git-ignored)
 *   npm run trace -- RE-2026-00194                  where a number came from
 *
 * Exit code 1 if a self-check fails, so a broken result can never pass silently.
 */
import "reflect-metadata";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "../app.module.js";
import { formatReportText, formatResultsMarkdown, formatTrace, reportCsvFiles } from "../reporting/format.js";
import { ReportingService } from "../reporting/reporting.service.js";

async function main(args: string[]): Promise<number> {
  const baseDir = process.env.INIT_CWD ?? process.cwd();
  const option = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ["error", "warn"] });
  try {
    const reporting = app.get(ReportingService);
    if (args[0] === "trace") {
      if (!args[1]) {
        console.error("Usage: npm run trace -- <invoice number or bank transaction id>");
        return 1;
      }
      console.log(formatTrace(await reporting.trace(args[1])));
      return 0;
    }
    const report = await reporting.build();
    console.log(formatReportText(report));
    const results = option("--results");
    if (results) {
      const file = path.resolve(baseDir, results);
      await writeFile(file, formatResultsMarkdown(report));
      console.log(`\nWrote ${file}`);
    }
    const csvDir = option("--csv");
    if (csvDir) {
      const dir = path.resolve(baseDir, csvDir);
      await mkdir(dir, { recursive: true });
      for (const [name, content] of Object.entries(reportCsvFiles(report))) await writeFile(path.join(dir, name), content);
      console.log(`Wrote CSV files to ${dir} (they contain customer names: keep them out of git)`);
    }
    return report.checks.every((c) => c.ok) ? 0 : 1;
  } finally {
    await app.close();
  }
}

process.exitCode = await main(process.argv.slice(2));
