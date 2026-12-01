/**
 * Payment booking on the real export. Counts are regression checks (D-009) and reconcile with the
 * evidence in docs/accounting-rules.md (O-8, O-9).
 */
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AccountingService } from "../src/accounting/accounting.service.js";
import { IngestionService } from "../src/ingestion/ingestion.service.js";
import { resolveInputFiles } from "../src/ingestion/source-files.js";
import { IssuesService } from "../src/issues/issues.service.js";
import { PrismaService } from "../src/prisma/prisma.service.js";
import { ValidationService } from "../src/validation/validation.service.js";
import { API_DIR, freshMigratedTestDatabase, TEST_DATABASE_URL } from "./helpers/db.js";

const EXPORT_DIR = path.resolve(API_DIR, "../../export");
const BASE_FILES = ["chart_of_accounts.csv", "partners.csv", "fx_rates.csv", "invoices.csv", "bank_transactions.json"];

let prisma: PrismaService;
let service: IngestionService;
const ingest = async (names: string[]) => service.ingest(await resolveInputFiles(names, EXPORT_DIR), "test");
const currentIssues = async (runId: number) =>
  Object.fromEntries(
    (await prisma.issue.groupBy({ by: ["ruleId"], _count: true, orderBy: { ruleId: "asc" }, where: { ruleId: { startsWith: "PAYMENT_" }, lastSeenRunId: BigInt(runId) } }))
      .map((r) => [r.ruleId, r._count]),
  );

beforeAll(async () => {
  await freshMigratedTestDatabase();
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  prisma = new PrismaService();
  const issues = new IssuesService();
  service = new IngestionService(prisma, issues, new ValidationService(issues), new AccountingService(issues));
});
afterAll(() => prisma.$disconnect());

describe("payments in the real export", () => {
  it("first export: books every identifiable transaction and leaves differences open", async () => {
    const run = await ingest(BASE_FILES);
    expect(run.payments).toEqual({
      payments: 1299, // 1,202 exact + 19 multi-invoice + 55 half + 18 over by 10.00 + 5 tied to invoices corrected later
      bankFees: 30, refunds: 8, unchanged: 0, reversed: 0,
      notBooked: 25, // "Rechnung" from unknown payers: no clearing account (O-9)
      partial: 56, overpaid: 18, fxDifferences: 33,
    });
    expect(await currentIssues(run.runId)).toEqual({
      PAYMENT_FX_DIFFERENCE: 33, PAYMENT_OVERPAID: 18, PAYMENT_PARTIAL: 56, PAYMENT_REFUND_TO_CONFIRM: 8, PAYMENT_UNIDENTIFIED: 25,
    });
    const totals = await prisma.journalLine.aggregate({ _sum: { debitCents: true, creditCents: true } });
    expect(totals._sum.debitCents).toBe(totals._sum.creditCents);
  });

  it("books every bank transaction once, except the 25 unidentified ones", async () => {
    const [r] = await prisma.$queryRaw<{ txs: bigint; booked: bigint; unbooked: bigint }[]>`
      SELECT (SELECT count(*) FROM stg_bank_transaction) AS txs,
             (SELECT count(DISTINCT source_row_id) FROM journal_entry WHERE entry_type IN ('payment','bank_fee','refund')) AS booked,
             (SELECT count(*) FROM stg_bank_transaction t WHERE NOT EXISTS
                (SELECT 1 FROM journal_entry e WHERE e.source_row_id = t.source_row_id)) AS unbooked`;
    expect([Number(r.txs), Number(r.booked), Number(r.unbooked)]).toEqual([1362, 1337, 25]);
    const unbooked = await prisma.issue.findMany({ where: { ruleId: "PAYMENT_UNIDENTIFIED" } });
    expect(unbooked.every((i) => i.message.includes('(reference "Rechnung")'))).toBe(true);
  });

  it("bank account 1800 equals the sum of all booked transactions (EUR, USD at estimated rates)", async () => {
    const [r] = await prisma.$queryRaw<{ bank: bigint; eurTxs: bigint }[]>`
      SELECT (SELECT sum(debit_cents - credit_cents) FROM journal_line WHERE account = '1800' AND currency = 'EUR') AS bank,
             (SELECT sum(t.amount_cents) FROM stg_bank_transaction t WHERE t.currency = 'EUR'
                AND EXISTS (SELECT 1 FROM journal_entry e WHERE e.source_row_id = t.source_row_id)) AS "eurTxs"`;
    expect(String(r.bank)).toBe(String(r.eurTxs));
  });

  it("links each payment line to the invoice it settles and to its bank row", async () => {
    const line = await prisma.journalLine.findFirstOrThrow({
      where: { documentNo: "RE-2026-00041" }, include: { entry: { include: { sourceRow: true } } },
    });
    expect([line.account, line.creditCents, line.entry.documentNo]).toEqual(["1200", 473555n, "TX000410"]);
    expect(JSON.parse(line.entry.sourceRow.rawText)).toMatchObject({ id: "TX000410", reference: "RE-2026-00041" });
  });

  it("after the delta: four customers who paid the old amount now have a credit; nothing is rebooked", async () => {
    const run = await ingest(["invoices_delta_2026-10-31.csv"]);
    expect(run.payments).toMatchObject({ payments: 0, bankFees: 0, refunds: 0, unchanged: 1337, partial: 56, overpaid: 22, fxDifferences: 33 });
    const over = await prisma.issue.findMany({ where: { ruleId: "PAYMENT_OVERPAID", firstSeenRunId: BigInt(run.runId) }, orderBy: { entityKey: "asc" } });
    expect(over.map((i) => i.entityKey)).toEqual(["RE-2026-00194", "RE-2026-00598", "RE-2026-00798", "RE-2026-00964"]);
    expect(over[0].message).toBe("RE-2026-00194: paid 12425.66 for 11183.09 EUR; the excess of 1242.57 is a credit on K00038's account (O-8).");
  });

  it("is idempotent: a re-run books nothing and keeps every payment issue current", async () => {
    const entries = await prisma.journalEntry.count();
    const run = await ingest([EXPORT_DIR]);
    expect(await prisma.journalEntry.count()).toBe(entries);
    expect(await currentIssues(run.runId)).toEqual({
      PAYMENT_FX_DIFFERENCE: 33, PAYMENT_OVERPAID: 22, PAYMENT_PARTIAL: 56, PAYMENT_REFUND_TO_CONFIRM: 8, PAYMENT_UNIDENTIFIED: 25,
    });
  });
});
