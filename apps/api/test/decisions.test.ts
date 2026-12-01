/** S8: decisions are recorded, applied on the next run, visible in the books, and reversible. */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AccountingService } from "../src/accounting/accounting.service.js";
import { DecisionError, DecisionsService } from "../src/decisions/decisions.service.js";
import { IngestionService } from "../src/ingestion/ingestion.service.js";
import { resolveInputFiles } from "../src/ingestion/source-files.js";
import { IssuesService } from "../src/issues/issues.service.js";
import { INVOICE_HEADER } from "../src/parse/records.js";
import { PrismaService } from "../src/prisma/prisma.service.js";
import { ReportingService } from "../src/reporting/reporting.service.js";
import { ValidationService } from "../src/validation/validation.service.js";
import { API_DIR, freshMigratedTestDatabase, TEST_DATABASE_URL } from "./helpers/db.js";

const EXPORT_DIR = path.resolve(API_DIR, "../../export");
let prisma: PrismaService;
let ingestion: IngestionService;
let decisions: DecisionsService;
let reporting: ReportingService;
let tmp: string;
const reevaluate = () => ingestion.ingest([], "test re-evaluate");
const by = { reason: "test", decidedBy: "finance lead" };
const issueFor = (ruleId: string, entityKey: string) => prisma.issue.findFirstOrThrow({ where: { ruleId, entityKey } });

beforeAll(async () => {
  await freshMigratedTestDatabase();
  tmp = await mkdtemp(path.join(tmpdir(), "decisions-"));
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  prisma = new PrismaService();
  const issues = new IssuesService();
  ingestion = new IngestionService(prisma, issues, new ValidationService(issues), new AccountingService(issues));
  decisions = new DecisionsService(prisma);
  reporting = new ReportingService(prisma);
  for (const files of [["chart_of_accounts.csv", "partners.csv", "fx_rates.csv", "invoices.csv", "bank_transactions.json"], ["invoices_delta_2026-10-31.csv"]]) {
    await ingestion.ingest(await resolveInputFiles(files, EXPORT_DIR), "test");
  }
});
afterAll(async () => {
  await prisma.$disconnect();
  await rm(tmp, { recursive: true, force: true });
});

describe("assigning an unidentified payment to an invoice", () => {
  const INVOICE = "RE-2026-00298"; // an open invoice of K00011

  it("books the payment against the invoice on the next run, and the reports show it", async () => {
    const issue = await issueFor("PAYMENT_UNIDENTIFIED", "TX001330");
    const d = await decisions.record({ issueId: issue.id, type: "assign_to_invoice", payload: { invoiceNo: INVOICE }, ...by });
    const run = await reevaluate();
    expect(run.payments).toMatchObject({ payments: 1, notBooked: 24 });

    const entry = await prisma.journalEntry.findFirstOrThrow({ where: { documentNo: "TX001330", entryType: "payment" }, include: { lines: true } });
    expect(entry.decisionId).toBe(d.id);
    expect(entry.lines.find((l) => l.account === "1200")).toMatchObject({ documentNo: INVOICE, creditCents: 6168n, partnerNo: "K00011" });

    const report = await reporting.build();
    expect(report.checks.filter((c) => !c.ok)).toEqual([]);
    expect(report.bank.unbooked).toHaveLength(24);
    expect(report.openItems.find((o) => o.documentNo === INVOICE)?.status).toBe("part_paid");
    expect(report.currentIssues.find((i) => i.ruleId === "PAYMENT_UNIDENTIFIED")).toMatchObject({ count: 24 });
  });

  it("keeps the decision applied on later runs without booking again", async () => {
    const before = await prisma.journalEntry.count();
    await ingestion.ingest(await resolveInputFiles([EXPORT_DIR], "/"), "test rerun");
    expect(await prisma.journalEntry.count()).toBe(before);
  });

  it("allows only one active decision per issue", async () => {
    const issue = await issueFor("PAYMENT_UNIDENTIFIED", "TX001330");
    await expect(decisions.record({ issueId: issue.id, type: "acknowledge", payload: {}, ...by })).rejects.toThrow(/already has an active decision/);
  });

  it("withdrawing reverses the booking on its original posting date and makes the payment unbooked again", async () => {
    const d = await prisma.decision.findFirstOrThrow({ where: { decisionType: "assign_to_invoice", withdrawnAt: null } });
    await decisions.withdraw(d.id, "finance lead", "wrong customer");
    const run = await reevaluate();
    expect(run.payments).toMatchObject({ reversed: 1, notBooked: 25 });

    const reversal = await prisma.journalEntry.findFirstOrThrow({ where: { documentNo: "TX001330", entryType: "reversal" }, include: { reverses: true } });
    expect([reversal.ruleId, reversal.decisionId, reversal.postingDate.toISOString().slice(0, 10)]).toEqual(["D-035", d.id, "2026-09-23"]);
    const report = await reporting.build();
    expect(report.checks.filter((c) => !c.ok)).toEqual([]);
    expect(report.bank.unbooked).toHaveLength(25);
    expect(report.openItems.find((o) => o.documentNo === INVOICE)?.status).toBe("open");

    // A new decision can be recorded after the withdrawal.
    const issue = await issueFor("PAYMENT_UNIDENTIFIED", "TX001330");
    await decisions.record({ issueId: issue.id, type: "acknowledge", payload: {}, ...by });
    expect((await reporting.build()).currentIssues.find((i) => i.ruleId === "PAYMENT_UNIDENTIFIED")).toMatchObject({ count: 25, decided: 1 });
  });
});

describe("choosing the valid version of a conflicting invoice", () => {
  it("excludes a conflict until decided, books the chosen version, and reverses it on withdrawal", async () => {
    const header = INVOICE_HEADER.join(";");
    await writeFile(path.join(tmp, "invoices_conflict.csv"), [
      header,
      "RE-2026-09999;K00001;10.11.2026;24.11.2026;EUR;100,00;19;19,00;119,00;Rechnung;Werkzeugsatz Profi;open",
      "RE-2026-09999;K00001;10.11.2026;24.11.2026;EUR;200,00;19;38,00;238,00;Rechnung;Werkzeugsatz Profi;open",
      "",
    ].join("\n"));
    await ingestion.ingest(await resolveInputFiles(["invoices_conflict.csv"], tmp), "test conflict");
    expect(await prisma.journalEntry.count({ where: { documentNo: "RE-2026-09999" } })).toBe(0);

    const issue = await issueFor("INVOICE_VERSION_CONFLICT", "RE-2026-09999");
    await expect(decisions.record({ issueId: issue.id, type: "choose_version", payload: { row: "invoices_conflict.csv#9" }, ...by }))
      .rejects.toThrow(/one of: invoices_conflict.csv#2, invoices_conflict.csv#3/);
    const d = await decisions.record({ issueId: issue.id, type: "choose_version", payload: { row: "invoices_conflict.csv#3" }, ...by });
    await reevaluate();
    const booked = await prisma.journalEntry.findFirstOrThrow({ where: { documentNo: "RE-2026-09999" }, include: { lines: true } });
    expect([booked.decisionId, booked.lines.find((l) => l.account === "1200")?.debitCents]).toEqual([d.id, 23800n]);

    await decisions.withdraw(d.id, "finance lead", "not sure yet");
    await reevaluate();
    const entries = await prisma.journalEntry.findMany({ where: { documentNo: "RE-2026-09999" }, orderBy: { id: "asc" } });
    expect(entries.map((e) => [e.entryType, e.ruleId])).toEqual([["invoice", "O-1"], ["reversal", "D-035"]]);
    expect((await reporting.build()).checks.filter((c) => !c.ok)).toEqual([]);
  });
});

describe("invalid decisions change nothing", () => {
  it.each([
    [{ type: "merge" }, /unknown decision type/],
    [{ type: "choose_version" }, /applies to INVOICE_VERSION_CONFLICT/],
    [{ type: "assign_to_invoice", payload: { invoiceNo: "RE-2026-99999" } }, /not a booked invoice/],
    [{ type: "acknowledge", reason: "" }, /needs --reason and --by/],
  ])("%o", async (over, error) => {
    const issue = await issueFor("PAYMENT_UNIDENTIFIED", "TX001331");
    await expect(decisions.record({ issueId: issue.id, payload: {}, ...by, ...over } as never)).rejects.toThrow(error);
    await expect(decisions.record({ issueId: issue.id, payload: {}, ...by, ...over } as never)).rejects.toBeInstanceOf(DecisionError);
  });
});
