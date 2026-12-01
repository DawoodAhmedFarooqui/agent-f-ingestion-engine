/**
 * Validation on the real export. Counts are regression checks (D-009); the evidence test documents
 * why "the corrected version wins" is a reasonable rule for this data (D-025).
 */
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { IngestionService } from "../src/ingestion/ingestion.service.js";
import { resolveInputFiles } from "../src/ingestion/source-files.js";
import { IssuesService } from "../src/issues/issues.service.js";
import { extractInvoiceReferences } from "../src/parse/references.js";
import { AccountingService } from "../src/accounting/accounting.service.js";
import { PrismaService } from "../src/prisma/prisma.service.js";
import { ValidationService } from "../src/validation/validation.service.js";
import { API_DIR, freshMigratedTestDatabase, TEST_DATABASE_URL } from "./helpers/db.js";

const EXPORT_DIR = path.resolve(API_DIR, "../../export");
const BASE_FILES = ["chart_of_accounts.csv", "partners.csv", "fx_rates.csv", "invoices.csv", "bank_transactions.json"];

let prisma: PrismaService;
let validation: ValidationService;
let service: IngestionService;
const ingest = async (names: string[]) => service.ingest(await resolveInputFiles(names, EXPORT_DIR), "test");

async function issuesByRule(): Promise<Record<string, number>> {
  // Validation findings only; booking and payment issues are tested in accounting tests.
  const rows = await prisma.issue.groupBy({
    by: ["ruleId"], _count: true, orderBy: { ruleId: "asc" },
    where: { NOT: [{ ruleId: { startsWith: "PAYMENT_" } }, { ruleId: { startsWith: "BOOKING_" } }] },
  });
  return Object.fromEntries(rows.map((r) => [r.ruleId, r._count]));
}

beforeAll(async () => {
  await freshMigratedTestDatabase();
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  prisma = new PrismaService();
  const issues = new IssuesService();
  validation = new ValidationService(issues);
  service = new IngestionService(prisma, issues, validation, new AccountingService(issues));
});
afterAll(() => prisma.$disconnect());

describe("validation of the real export", () => {
  it("after the first export: finds exactly the problems profiled in the data", async () => {
    const run = await ingest(BASE_FILES);
    expect(await issuesByRule()).toEqual({
      BANK_FOREIGN_CURRENCY_ON_ACCOUNT: 1, // 38 USD transactions on the EUR account
      INVOICE_CORRECTED: 12, // open + corrected versions of the same invoice number
      INVOICE_DUPLICATE_ROW: 30, // identical rows repeated within invoices.csv
      INVOICE_TOTAL_MISMATCH: 24, // net + VAT differs from gross by 1 cent (on the version that counts)
      PARTNER_COUNTRY_MISSING: 1, // K00018
      PARTNER_NAME_WHITESPACE: 1, // K00161
      PARTNER_POSSIBLE_DUPLICATE: 1, // K00004 + K00161
      PARTNER_VAT_ID_IMPLAUSIBLE: 2, // K00043 "DE12345", K00059 "n/a"
    });
    expect(run.validation).toMatchObject({ partners: 161, invoices: 1690, bankTransactions: 1362, excluded: 0 });
  });

  it("after the delta: five more corrections, all 1770 invoice numbers usable", async () => {
    const run = await ingest(["invoices_delta_2026-10-31.csv"]);
    expect(run.validation).toMatchObject({ invoices: 1770, excluded: 0 });
    expect((await issuesByRule()).INVOICE_CORRECTED).toBe(17);
    const delta = await prisma.issue.findMany({ where: { ruleId: "INVOICE_CORRECTED", firstSeenRunId: BigInt(run.runId) }, orderBy: { entityKey: "asc" } });
    expect(delta.map((i) => i.entityKey)).toEqual(["RE-2026-00098", "RE-2026-00194", "RE-2026-00598", "RE-2026-00798", "RE-2026-00964"]);
  });

  it("a re-run adds no issues; every issue current before is marked as seen again", async () => {
    const before = await prisma.issue.count();
    const previousRun = await prisma.importRun.findFirstOrThrow({ orderBy: { id: "desc" } });
    const current = await prisma.issue.count({ where: { lastSeenRunId: previousRun.id } });
    const run = await ingest(BASE_FILES);
    expect(await prisma.issue.count()).toBe(before);
    expect(await prisma.issue.count({ where: { lastSeenRunId: BigInt(run.runId) } })).toBe(current);
    // Not current: only the RE-2026-00098 part-payment issue against the gross the delta corrected away.
    const stale = await prisma.issue.findMany({ where: { lastSeenRunId: { lt: BigInt(run.runId) } } });
    expect(stale.map((i) => `${i.ruleId} ${i.entityKey}`)).toEqual(["PAYMENT_PARTIAL RE-2026-00098"]);
  });

  it("links each issue to the source rows behind it", async () => {
    const dup = await prisma.issue.findUniqueOrThrow({
      where: { fingerprint: "PARTNER_POSSIBLE_DUPLICATE:partner:K00004+K00161" },
      include: { sourceRows: { include: { sourceRow: true } } },
    });
    expect(dup.sourceRows.map((l) => l.sourceRow.rawText.split(",")[0]).sort()).toEqual(["K00004", "K00161"]);
    const corr = await prisma.issue.findFirstOrThrow({
      where: { ruleId: "INVOICE_CORRECTED", entityKey: "RE-2026-00194" },
      include: { sourceRows: { include: { sourceRow: { include: { sourceFile: true } } } } },
    });
    expect(corr.sourceRows.map((l) => `${l.sourceRow.sourceFile.fileName}#${l.sourceRow.rowNumber}`).sort()).toEqual([
      "invoices.csv#1107", "invoices_delta_2026-10-31.csv#17",
    ]);
  });

  it("the resolved view uses the corrected version", async () => {
    const resolved = await validation.resolve(prisma);
    const inv = resolved.invoices.get("RE-2026-00194")!;
    expect([inv.value.status, inv.value.grossCents, inv.ref.fileName]).toEqual(["corrected", 1118309n, "invoices_delta_2026-10-31.csv"]);
    expect(resolved.partners.get("K00161")?.value.name).toBe("Hoffmann Service GmbH");
  });

  it("evidence: every invoice corrected in the first export was paid exactly its corrected amount", async () => {
    const firstExport = await prisma.issue.findMany({ where: { ruleId: "INVOICE_CORRECTED", NOT: { entityKey: { in: ["RE-2026-00098", "RE-2026-00194", "RE-2026-00598", "RE-2026-00798", "RE-2026-00964"] } } } });
    const resolved = await validation.resolve(prisma);
    const payments = [...resolved.bankTransactions.values()].flatMap((t) =>
      extractInvoiceReferences(t.value.reference).map((r) => ({ invoiceNo: r.invoiceNo, cents: t.value.amountCents })),
    );
    let paid = 0;
    for (const issue of firstExport) {
      const inv = resolved.invoices.get(issue.entityKey)!;
      const pays = payments.filter((p) => p.invoiceNo === issue.entityKey);
      for (const p of pays) {
        expect(p.cents < 0n ? -p.cents : p.cents, issue.entityKey).toBe(inv.value.grossCents);
        paid++;
      }
    }
    expect(paid).toBe(10); // the other 2 corrected invoices are unpaid
  });
});
