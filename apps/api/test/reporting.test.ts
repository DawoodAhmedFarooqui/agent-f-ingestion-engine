/** Reports on the real export (first export, then delta). Counts are regression checks (D-009). */
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AccountingService } from "../src/accounting/accounting.service.js";
import { IngestionService } from "../src/ingestion/ingestion.service.js";
import { resolveInputFiles } from "../src/ingestion/source-files.js";
import { IssuesService } from "../src/issues/issues.service.js";
import { PrismaService } from "../src/prisma/prisma.service.js";
import { eur, formatResultsMarkdown, formatTrace, openItemSummary, reportCsvFiles, toCsv } from "../src/reporting/format.js";
import { type Report, ReportingService } from "../src/reporting/reporting.service.js";
import { ValidationService } from "../src/validation/validation.service.js";
import { API_DIR, freshMigratedTestDatabase, TEST_DATABASE_URL } from "./helpers/db.js";

const EXPORT_DIR = path.resolve(API_DIR, "../../export");
let prisma: PrismaService;
let reporting: ReportingService;
let report: Report;

beforeAll(async () => {
  await freshMigratedTestDatabase();
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  prisma = new PrismaService();
  const issues = new IssuesService();
  const service = new IngestionService(prisma, issues, new ValidationService(issues), new AccountingService(issues));
  for (const files of [["chart_of_accounts.csv", "partners.csv", "fx_rates.csv", "invoices.csv", "bank_transactions.json"], ["invoices_delta_2026-10-31.csv"]]) {
    await service.ingest(await resolveInputFiles(files, EXPORT_DIR), "test");
  }
  reporting = new ReportingService(prisma);
  report = await reporting.build();
});
afterAll(() => prisma.$disconnect());

describe("report on the real export", () => {
  it("passes every self-check", () => {
    expect(report.checks.filter((c) => !c.ok)).toEqual([]);
    expect(report.checks).toHaveLength(7);
  });

  it("open items by status", () => {
    const [recv, pay] = openItemSummary(report.openItems);
    expect(Object.fromEntries(recv.statuses.map((s) => [s.status, s.count]))).toEqual({
      open: 342, part_paid: 56, paid: 827, overpaid: 22, paid_fx_difference: 33, credit_note: 40,
    });
    expect(Object.fromEntries(pay.statuses.map((s) => [s.status, s.count]))).toEqual({ open: 70, paid: 380 });
    const over = report.openItems.find((o) => o.documentNo === "RE-2026-00194")!;
    expect([over.status, over.openEurCents]).toEqual(["overpaid", -124257n]);
  });

  it("bank reconciliation lists exactly the 25 unbooked receipts", () => {
    expect([report.bank.statementCount, report.bank.bookedCount, report.bank.unbooked.length]).toEqual([1362, 1337, 25]);
    expect(report.bank.byCurrency.find((c) => c.currency === "EUR")?.unbookedCents).toBe(1445720n);
    expect(new Set(report.bank.unbooked.map((u) => u.ruleId))).toEqual(new Set(["PAYMENT_UNIDENTIFIED"]));
  });

  it("the results document contains no customer names, e-mails or IBANs", async () => {
    const md = formatResultsMarkdown(report);
    const partners = await prisma.stgPartner.findMany();
    const leaks = partners.flatMap((p) => [p.name, p.email, p.iban, p.contactPerson].filter((v): v is string => !!v && md.includes(v)));
    expect(leaks).toEqual([]);
    expect(md).toMatch(/Self-checks: \*\*all passed\*\*/);
    expect(md).toContain("RE-2026-00194"); // the trace example
  });

  it("traces an invoice through both versions, its reversal, rebooking, payment and issues", async () => {
    const text = formatTrace(await reporting.trace("RE-2026-00194"));
    expect(text).toContain("invoices.csv line 1107");
    expect(text).toContain("invoices_delta_2026-10-31.csv line 17 (file");
    expect(text).toMatch(/reversal RE-2026-00194, posted 2026-10-31/);
    expect(text).toMatch(/payment TX000195.*\n.*bank_transactions\.json record/);
    expect(text).toContain("PAYMENT_OVERPAID");
    expect(formatTrace(await reporting.trace("NOPE"))).toBe('Nothing found for "NOPE".');
  });

  it("writes CSV lists with every open item", () => {
    const csv = reportCsvFiles(report);
    expect(csv["open-items.csv"].trim().split("\n")).toHaveLength(report.openItems.length + 1);
    expect(csv["bank-not-booked.csv"].trim().split("\n")).toHaveLength(26);
  });
});

describe("formatting", () => {
  it("formats euro cents exactly", () => {
    expect([eur(0n), eur(5n), eur(-124257n), eur(4512433197n)]).toEqual(["0.00", "0.05", "-1,242.57", "45,124,331.97"]);
  });
  it("escapes CSV cells", () => {
    expect(toCsv(["a", "b"], [['say "hi"', "x;y"], [null, new Date("2026-01-02T00:00:00Z")]])).toBe('a;b\n"say ""hi""";"x;y"\n;2026-01-02\n');
  });
});
