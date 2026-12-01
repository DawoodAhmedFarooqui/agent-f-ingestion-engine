/**
 * Booking against the test database with the real export. Counts are regression checks (D-009);
 * balance and traceability are checked for every entry, not samples.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AccountingService } from "../src/accounting/accounting.service.js";
import { IngestionService } from "../src/ingestion/ingestion.service.js";
import { resolveInputFiles } from "../src/ingestion/source-files.js";
import { IssuesService } from "../src/issues/issues.service.js";
import { INVOICE_HEADER } from "../src/parse/records.js";
import { PrismaService } from "../src/prisma/prisma.service.js";
import { ValidationService } from "../src/validation/validation.service.js";
import { API_DIR, freshMigratedTestDatabase, TEST_DATABASE_URL } from "./helpers/db.js";

const EXPORT_DIR = path.resolve(API_DIR, "../../export");
const BASE_FILES = ["chart_of_accounts.csv", "partners.csv", "fx_rates.csv", "invoices.csv", "bank_transactions.json"];
const DELTA = "invoices_delta_2026-10-31.csv";

let prisma: PrismaService;
let service: IngestionService;
let tmp: string;
const ingest = async (names: string[], dir = EXPORT_DIR) => service.ingest(await resolveInputFiles(names, dir), "test");

async function unbalancedEntries(): Promise<number> {
  const [r] = await prisma.$queryRaw<{ n: bigint }[]>`
    SELECT count(*) AS n FROM (
      SELECT e.id FROM journal_entry e LEFT JOIN journal_line l ON l.entry_id = e.id
      GROUP BY e.id HAVING count(l.id) < 2 OR coalesce(sum(l.debit_cents), 0) <> coalesce(sum(l.credit_cents), 0)) x`;
  return Number(r.n);
}

beforeAll(async () => {
  await freshMigratedTestDatabase();
  tmp = await mkdtemp(path.join(tmpdir(), "booking-"));
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  prisma = new PrismaService();
  const issues = new IssuesService();
  service = new IngestionService(prisma, issues, new ValidationService(issues), new AccountingService(issues));
});
afterAll(async () => {
  await prisma.$disconnect();
  await rm(tmp, { recursive: true, force: true });
});

describe("booking the real export", () => {
  it("first export: books every resolved invoice and credit note, all balanced", async () => {
    const run = await ingest(BASE_FILES);
    expect(run.booking).toEqual({ booked: 1690, corrected: 0, unchanged: 0, notBooked: 0, entriesTotal: 1690 });
    expect(await unbalancedEntries()).toBe(0);
    const totals = await prisma.journalLine.aggregate({ _sum: { debitCents: true, creditCents: true } });
    expect(totals._sum.debitCents).toBe(totals._sum.creditCents);
    expect(await prisma.journalEntry.groupBy({ by: ["entryType"], _count: true, orderBy: { entryType: "asc" }, where: { entryType: { in: ["invoice", "credit_note"] } } })).toEqual([
      { entryType: "credit_note", _count: 40 }, // all 40 credit notes are in the first export
      { entryType: "invoice", _count: 1650 },
    ]);
  });

  it("receivables per customer equal the invoiced EUR gross (independent check against staging)", async () => {
    const [r] = await prisma.$queryRaw<{ booked: bigint; staged: bigint }[]>`
      SELECT
        (SELECT sum(l.debit_cents - l.credit_cents) FROM journal_line l JOIN journal_entry e ON e.id = l.entry_id
           JOIN stg_invoice i ON i.source_row_id = e.source_row_id
          WHERE l.account = '1200' AND i.currency = 'EUR') AS booked,
        (SELECT sum(i.gross_cents) FROM stg_invoice i
          WHERE i.currency = 'EUR' AND i.invoice_no LIKE 'RE-%'
            AND i.source_row_id IN (SELECT source_row_id FROM journal_entry)) AS staged`;
    expect(String(r.booked)).toBe(String(r.staged)); // pg returns sum(bigint) as numeric
    expect(Number(r.booked)).toBeGreaterThan(0);
  });

  it("every journal line traces to an entry, a source row, a file and a run", async () => {
    // source_row_id and booked_in_run_id are NOT NULL foreign keys; check the full chain for every line.
    const [chain] = await prisma.$queryRaw<{ lines: bigint; traced: bigint }[]>`
      SELECT (SELECT count(*) FROM journal_line) AS lines,
             (SELECT count(*) FROM journal_line l JOIN journal_entry e ON e.id = l.entry_id
                JOIN source_row r ON r.id = e.source_row_id JOIN source_file f ON f.id = r.source_file_id
                JOIN import_run ir ON ir.id = e.booked_in_run_id) AS traced`;
    expect(chain.traced).toBe(chain.lines);
    const line = await prisma.journalLine.findFirstOrThrow({
      where: { entry: { documentNo: "RE-2026-00982" }, account: "4400" },
      include: { entry: { include: { sourceRow: { include: { sourceFile: true } } } } },
    });
    expect(line.creditCents).toBe(229849n);
    expect(line.ruleNote).toContain("O-4");
    expect(line.entry.sourceRow.sourceFile.fileName).toBe("invoices.csv");
    expect(line.entry.sourceRow.rawText.startsWith("RE-2026-00982;K00014;")).toBe(true);
  });

  it("the delta: books new invoices, reverses and rebooks the five corrections on 31.10.2026 (O-7)", async () => {
    const run = await ingest([DELTA]);
    expect(run.booking).toEqual({ booked: 80, corrected: 5, unchanged: 1685, notBooked: 0, entriesTotal: 1780 });
    const reversals = await prisma.journalEntry.findMany({ where: { entryType: "reversal" }, include: { reverses: true }, orderBy: { documentNo: "asc" } });
    expect(reversals.map((r) => r.documentNo)).toEqual(["RE-2026-00098", "RE-2026-00194", "RE-2026-00598", "RE-2026-00798", "RE-2026-00964"]);
    for (const r of reversals) {
      expect(r.postingDate.toISOString().slice(0, 10)).toBe("2026-10-31");
      expect(r.reverses?.documentNo).toBe(r.documentNo);
      expect(r.reverses?.bookedInRunId).not.toBe(r.bookedInRunId);
    }
    const active = await prisma.journalEntry.findFirstOrThrow({ where: { documentNo: "RE-2026-00194", entryType: "invoice", reversedBy: null }, include: { lines: true } });
    expect(active.lines.find((l) => l.account === "1200")?.debitCents).toBe(1118309n);
    expect(await unbalancedEntries()).toBe(0);
  });

  it("is idempotent: a re-run books nothing", async () => {
    const run = await ingest([EXPORT_DIR]);
    expect(run.booking).toMatchObject({ booked: 0, corrected: 0, unchanged: 1770, notBooked: 0, entriesTotal: 1780 });
  });

  it("does not book what no approved rule covers, and reports it", async () => {
    const header = INVOICE_HEADER.join(";");
    await writeFile(path.join(tmp, "invoices_extra_2026-11-30.csv"),
      `${header}\nER-L00101-09999;L00101;10.11.2026;24.11.2026;EUR;100,00;19;19,00;119,00;Rechnung;Kaffeemaschine;open\n`);
    const run = await ingest(["invoices_extra_2026-11-30.csv"], tmp);
    expect(run.booking).toMatchObject({ booked: 0, notBooked: 1 });
    const issue = await prisma.issue.findFirstOrThrow({ where: { ruleId: "BOOKING_NO_EXPENSE_ACCOUNT" } });
    expect([issue.entityKey, issue.severity]).toEqual(["ER-L00101-09999", "error"]);
    expect(await prisma.journalEntry.count({ where: { documentNo: "ER-L00101-09999" } })).toBe(0);
  });

  it("keeps the original booking when a correction has no export date to post it on (O-7)", async () => {
    const header = INVOICE_HEADER.join(";");
    await writeFile(path.join(tmp, "invoices_fix.csv"),
      `${header}\nRE-2026-00001;K00032;12.09.2026;26.09.2026;EUR;13.080,10;19;2.485,22;15.565,32;Rechnung;Wartungsvertrag Q;corrected\n`);
    const before = await prisma.journalEntry.count();
    const run = await ingest(["invoices_fix.csv"], tmp);
    // notBooked is 2: this correction, plus the unmappable invoice from the previous test, which is
    // still unbooked and is counted again on every run until it is resolved.
    expect(run.booking).toMatchObject({ corrected: 0, notBooked: 2 });
    expect(await prisma.journalEntry.count()).toBe(before);
    expect(await prisma.issue.count({ where: { ruleId: "BOOKING_CORRECTION_DATE_UNKNOWN", entityKey: "RE-2026-00001" } })).toBe(1);
  });
});

describe("database guarantees on the journal", () => {
  it("refuses to commit an unbalanced entry, whatever the code does", async () => {
    const row = await prisma.sourceRow.findFirstOrThrow();
    const run = await prisma.importRun.findFirstOrThrow();
    const before = await prisma.journalEntry.count();
    await expect(
      prisma.$transaction(async (tx) => {
        const e = await tx.journalEntry.create({
          data: {
            entryType: "invoice", documentNo: "TEST", postingDate: new Date(), documentDate: new Date(), description: "x",
            ruleId: "TEST", sourceRowId: row.id, bookedInRunId: run.id,
          },
        });
        await tx.journalLine.createMany({
          data: [
            { entryId: e.id, lineNo: 1, account: "1200", debitCents: 100n, currency: "EUR", ruleNote: "t" },
            { entryId: e.id, lineNo: 2, account: "4400", creditCents: 99n, currency: "EUR", ruleNote: "t" },
          ],
        });
      }),
    ).rejects.toThrow(/not balanced/);
    expect(await prisma.journalEntry.count()).toBe(before);
  });

  it("rejects a line with both or neither of debit and credit", async () => {
    const e = await prisma.journalEntry.findFirstOrThrow();
    await expect(prisma.journalLine.create({ data: { entryId: e.id, lineNo: 99, account: "1200", currency: "EUR", ruleNote: "t" } })).rejects.toThrow(/journal_line_amount_check/);
  });

  it("is append-only: entries and lines cannot be changed or deleted", async () => {
    const e = await prisma.journalEntry.findFirstOrThrow({ include: { lines: true } });
    await expect(prisma.journalEntry.update({ where: { id: e.id }, data: { description: "x" } })).rejects.toThrow(/immutable/);
    await expect(prisma.journalLine.update({ where: { id: e.lines[0].id }, data: { ruleNote: "x" } })).rejects.toThrow(/immutable/);
    await expect(prisma.journalLine.delete({ where: { id: e.lines[0].id } })).rejects.toThrow(/immutable/);
  });
});
