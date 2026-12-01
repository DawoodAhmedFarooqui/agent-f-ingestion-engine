/**
 *   npm run issues [-- --rule PAYMENT_UNIDENTIFIED] [--severity error] [--undecided]
 *   npm run decide -- <issue id> acknowledge                         --reason "…" --by "…"
 *   npm run decide -- <issue id> assign_to_invoice --invoice RE-…    --reason "…" --by "…"
 *   npm run decide -- <issue id> choose_version --row invoices.csv#17 --reason "…" --by "…"
 *   npm run decide -- withdraw <decision id>                         --reason "…" --by "…"
 *
 * After a decision is recorded or withdrawn, the books are re-evaluated at once (an import run with no new
 * files), so the effect of the decision is visible immediately.
 */
import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "../app.module.js";
import { DecisionError, DecisionsService } from "../decisions/decisions.service.js";
import { IngestionFailedError, IngestionService } from "../ingestion/ingestion.service.js";
import { formatRunSummary } from "../ingestion/run-summary.js";

function options(args: string[]) {
  const get = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  return { get, has: (name: string) => args.includes(name), positional: args.filter((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--")) };
}

async function main(args: string[]): Promise<number> {
  const o = options(args);
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ["error", "warn"] });
  try {
    const decisions = app.get(DecisionsService);
    if (o.positional[0] === "issues") {
      const issues = await decisions.currentIssues({ ruleId: o.get("--rule"), severity: o.get("--severity"), undecided: o.has("--undecided") });
      for (const i of issues) {
        const d = i.decisions[0];
        const status = d ? `decided #${d.id} ${d.decisionType}` : "undecided";
        console.log(`#${i.id} [${i.severity}] ${i.ruleId} ${i.entityKey} (${status})\n    ${i.message}`);
      }
      console.log(`${issues.length} current issue(s).`);
      return 0;
    }

    const [first, second, type] = o.positional;
    const reason = o.get("--reason") ?? "";
    const by = o.get("--by") ?? "";
    let what: string;
    if (first === "withdraw") {
      if (!second) throw new DecisionError("usage: npm run decide -- withdraw <decision id> --reason … --by …");
      await decisions.withdraw(BigInt(second), by, reason);
      what = `Decision #${second} withdrawn.`;
    } else {
      if (!first || !second) throw new DecisionError("usage: npm run decide -- <issue id> <type> [--invoice …|--row …] --reason … --by …");
      const payload: Record<string, string> = {};
      if (o.get("--invoice")) payload.invoiceNo = o.get("--invoice")!;
      if (o.get("--row")) payload.row = o.get("--row")!;
      const d = await decisions.record({ issueId: BigInt(first), type: second, payload, reason, decidedBy: by });
      what = `Decision #${d.id} recorded: ${d.decisionType} on issue #${first}.`;
      void type;
    }
    console.log(`${what} Re-evaluating the books…\n`);
    const summary = await app.get(IngestionService).ingest([], `decide ${args.join(" ")}`);
    console.log(formatRunSummary(summary));
    return 0;
  } catch (err) {
    if (err instanceof DecisionError) {
      console.error(`Nothing was changed: ${err.message}`);
      return 1;
    }
    if (err instanceof IngestionFailedError) {
      console.error(`The decision is recorded, but re-evaluating failed (run #${err.runId}); nothing was booked: ${err.message}`);
      return 1;
    }
    throw err;
  } finally {
    await app.close();
  }
}

process.exitCode = await main(process.argv.slice(2));
