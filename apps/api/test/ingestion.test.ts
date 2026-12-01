/**
 * Integration tests for staging ingestion against the test database. Counts for the real export are
 * regression checks (D-009): row numbers include the CSV header line.
 */
import { spawnSync } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { IngestionFailedError, IngestionService, PARSE_ROW_INVALID } from "../src/ingestion/ingestion.service.js";
import { resolveInputFiles } from "../src/ingestion/source-files.js";
import { IssuesService } from "../src/issues/issues.service.js";
import { INVOICE_HEADER } from "../src/parse/records.js";
import { AccountingService } from "../src/accounting/accounting.service.js";
import { PrismaService } from "../src/prisma/prisma.service.js";
import { ValidationService } from "../src/validation/validation.service.js";
import { API_DIR, freshMigratedTestDatabase, TEST_DATABASE_URL } from "./helpers/db.js";

const EXPORT_DIR = path.resolve(API_DIR, "../../export");
const BASE_FILES = ["chart_of_accounts.csv", "partners.csv", "fx_rates.csv", "invoices.csv", "bank_transactions.json"];
const DELTA = "invoices_delta_2026-10-31.csv";

let prisma: PrismaService;
let service: IngestionService;
const tempDirs: string[] = [];

async function ingest(names: string[], dir = EXPORT_DIR) {
  return service.ingest(await resolveInputFiles(names, dir), `test ${names.join(" ")}`);
}

async function counts() {
  const [files, rows, partners, invoices, txs, statements, fx, accounts, issues] = await Promise.all([
    prisma.sourceFile.count(), prisma.sourceRow.count(), prisma.stgPartner.count(), prisma.stgInvoice.count(),
    prisma.stgBankTransaction.count(), prisma.stgBankStatement.count(), prisma.stgFxRate.count(),
    prisma.stgAccount.count(), prisma.issue.count(),
  ]);
  return { files, rows, partners, invoices, txs, statements, fx, accounts, issues };
}

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "ingest-"));
  tempDirs.push(dir);
  return dir;
}

beforeAll(() => {
  process.env.DATABASE_URL = TEST_DATABASE_URL; // read by PrismaService
  prisma = new PrismaService();
  const issues = new IssuesService();
  service = new IngestionService(prisma, issues, new ValidationService(issues), new AccountingService(issues));
});
beforeEach(freshMigratedTestDatabase);
afterAll(async () => {
  await prisma.$disconnect();
  await Promise.all(tempDirs.map((d) => rm(d, { recursive: true, force: true })));
});

describe("ingesting the real export", () => {
  it("loads the first export into staging with one source row per physical row", async () => {
    const summary = await ingest(BASE_FILES);
    expect(summary.files.map((f) => [f.fileName, f.status, f.rows, f.staged, f.rowErrors])).toEqual([
      ["chart_of_accounts.csv", "loaded", 25, 25, 0],
      ["partners.csv", "loaded", 161, 161, 0],
      ["fx_rates.csv", "loaded", 234, 234, 0],
      ["invoices.csv", "loaded", 1732, 1732, 0],
      ["bank_transactions.json", "loaded", 1362, 1362, 0],
    ]);
    // Header lines are source rows too: 26 + 162 + 235 + 1733 + 1362 (JSON has no header).
    // 212 issues: 72 from validation (validation.test.ts) and 140 from payments (payments.test.ts:
    // 56 part-paid, 18 overpaid, 33 FX differences, 8 refunds to confirm, 25 unidentified); none from parsing.
    expect(await counts()).toEqual({
      files: 5, rows: 3518, partners: 161, invoices: 1732, txs: 1362, statements: 1, fx: 234, accounts: 25, issues: 212,
    });
    expect(await prisma.issue.count({ where: { ruleId: PARSE_ROW_INVALID } })).toBe(0);
    const files = await prisma.sourceFile.findMany({ orderBy: { id: "asc" } });
    expect(files.find((f) => f.fileName === "partners.csv")?.encoding).toBe("windows-1252");
    const run = await prisma.importRun.findFirstOrThrow();
    expect(run.status).toBe("succeeded");
    expect(run.finishedAt).not.toBeNull();
    expect(run.summary).toMatchObject({ runId: Number(run.id) });
  });

  it("links every staged row to the exact line of the file it came from", async () => {
    await ingest(["invoices.csv", "partners.csv"]);
    const invoiceLines = (await readFile(path.join(EXPORT_DIR, "invoices.csv"), "utf8")).split("\r\n");
    const staged = await prisma.stgInvoice.findMany({ include: { sourceRow: { include: { sourceFile: true } } } });
    expect(staged).toHaveLength(1732);
    for (const s of staged) {
      expect(s.sourceRow.sourceFile.fileName).toBe("invoices.csv");
      expect(s.sourceRow.rawText).toBe(invoiceLines[s.sourceRow.rowNumber - 1]);
      expect(s.sourceRow.rawText.startsWith(`${s.invoiceNo};${s.partnerNo};`)).toBe(true);
    }
    const credit = staged.find((s) => s.invoiceNo === "RE-2026-01653")!;
    expect([credit.grossCents, credit.kind, credit.invoiceDate.toISOString().slice(0, 10)]).toEqual([
      -1306125n, "credit_note", "2026-04-13",
    ]);
    const partner = await prisma.stgPartner.findFirstOrThrow({ where: { partnerNo: "K00161" } });
    expect([partner.name, partner.nameWasTrimmed]).toEqual(["Hoffmann Service GmbH", true]);
  });

  it("is idempotent: loading the same files again stores nothing new", async () => {
    await ingest(BASE_FILES);
    const before = await counts();
    const second = await ingest(BASE_FILES);
    expect(second.files.every((f) => f.status === "skipped" && f.firstLoadedInRun === second.runId - 1)).toBe(true);
    expect(await counts()).toEqual(before);
    expect(await prisma.importRun.count({ where: { status: "succeeded" } })).toBe(2);
  });

  it("loads the delta export after the first one, adding exactly the delta's rows", async () => {
    await ingest(BASE_FILES);
    const before = await counts();
    const delta = await ingest([DELTA]);
    expect(delta.files).toMatchObject([{ fileName: DELTA, status: "loaded", rows: 145, staged: 145 }]);
    // +10 issues: 5 INVOICE_CORRECTED; 4 PAYMENT_OVERPAID (paid the old, higher amount); 1 PAYMENT_PARTIAL
    // for RE-2026-00098 against its corrected gross (the issue against the old gross stays as history).
    expect(await counts()).toEqual({ ...before, files: 6, rows: before.rows + 146, invoices: 1732 + 145, issues: before.issues + 10 });
    // The whole directory afterwards: everything is already known.
    const all = await ingest([EXPORT_DIR]);
    expect(all.files.map((f) => f.status)).toEqual(Array(6).fill("skipped"));
  });

  it("serialises concurrent runs: two runs with the same file both succeed, one loads and one skips", async () => {
    const files = await resolveInputFiles(["partners.csv"], EXPORT_DIR);
    const [a, b] = await Promise.all([service.ingest(files, "a"), service.ingest(files, "b")]);
    expect([a.files[0].status, b.files[0].status].sort()).toEqual(["loaded", "skipped"]);
    expect(await prisma.stgPartner.count()).toBe(161);
  });

  it("identifies files by content, not by name", async () => {
    const dir = await tempDir();
    await copyFile(path.join(EXPORT_DIR, "partners.csv"), path.join(dir, "partners_renamed.csv"));
    await ingest(["partners.csv"]);
    const renamed = await ingest(["partners_renamed.csv"], dir);
    expect(renamed.files[0]).toMatchObject({ status: "skipped", fileName: "partners_renamed.csv" });
    expect(await prisma.sourceFile.count()).toBe(1);
  });
});

describe("failures", () => {
  it("is all-or-nothing: a file-level error leaves nothing from the run and records why", async () => {
    const dir = await tempDir();
    await copyFile(path.join(EXPORT_DIR, "partners.csv"), path.join(dir, "partners.csv"));
    await writeFile(path.join(dir, "invoices.csv"), "Nr;Partner\nRE-1;K1\n");

    const error = await ingest([dir], "/").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(IngestionFailedError);
    expect((error as Error).message).toMatch(/^invoices\.csv: unexpected header/);

    const run = await prisma.importRun.findFirstOrThrow();
    expect([run.status, run.error, run.finishedAt === null]).toEqual(["failed", (error as Error).message, false]);
    // partners.csv was processed before the broken file, but nothing of it remains.
    expect(await counts()).toEqual({ files: 0, rows: 0, partners: 0, invoices: 0, txs: 0, statements: 0, fx: 0, accounts: 0, issues: 0 });
  });

  it("keeps unreadable rows as source rows, reports each as an issue once, and stages the rest", async () => {
    const dir = await tempDir();
    const header = INVOICE_HEADER.join(";");
    const good = "RE-2026-00001;K00001;17.03.2026;01.05.2026;EUR;100,00;19;19,00;119,00;Rechnung;x;open";
    const bad = "RE-2026-00002;K00001;31.02.2026;01.05.2026;EUR;1,5;19;19,00;119,00;Rechnung;x;open";
    await writeFile(path.join(dir, "invoices.csv"), [header, good, bad, ""].join("\r\n"));

    const summary = await ingest(["invoices.csv"], dir);
    expect(summary.files[0]).toMatchObject({ rows: 2, staged: 1, rowErrors: 1 });
    expect(await prisma.sourceRow.count()).toBe(3);
    expect(await prisma.stgInvoice.count()).toBe(1);

    const parseIssues = { ruleId: PARSE_ROW_INVALID };
    expect(await prisma.issue.count({ where: parseIssues })).toBe(1);
    const issue = await prisma.issue.findFirstOrThrow({ where: parseIssues, include: { sourceRows: { include: { sourceRow: true } } } });
    expect(issue).toMatchObject({ ruleId: PARSE_ROW_INVALID, severity: "error", entityKey: "invoices.csv#3" });
    expect(issue.message).toContain("Datum");
    expect(issue.message).toContain("Netto");
    expect(issue.sourceRows.map((l) => l.sourceRow.rawText)).toEqual([bad]);

    await ingest(["invoices.csv"], dir); // same bytes: skipped, no second issue
    expect(await prisma.issue.count({ where: parseIssues })).toBe(1);
  });

  it("does not allow staged rows to be changed or deleted", async () => {
    await ingest(["chart_of_accounts.csv"]);
    const account = await prisma.stgAccount.findFirstOrThrow();
    await expect(prisma.stgAccount.update({ where: { id: account.id }, data: { name: "x" } })).rejects.toThrow(/immutable/);
    await expect(prisma.stgAccount.delete({ where: { id: account.id } })).rejects.toThrow(/immutable/);
  });
});

describe("ingest CLI", () => {
  const cli = (args: string[]) =>
    spawnSync(process.execPath, ["--import", "tsx", "src/cli/ingest.ts", ...args], {
      cwd: API_DIR,
      env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL, INIT_CWD: EXPORT_DIR },
      encoding: "utf8",
    });

  it("loads files given relative to where the command was typed, then skips them on a re-run", () => {
    const first = cli(["chart_of_accounts.csv"]);
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toMatch(/Import run #\d+ succeeded: 1 file\(s\) loaded, 0 skipped/);
    const second = cli(["chart_of_accounts.csv"]);
    expect(second.status).toBe(0);
    expect(second.stdout).toMatch(/skipped \(already loaded in run #\d+\)/);
  });

  it("exits 1 and loads nothing for an unrecognised file", async () => {
    const r = cli(["README.md"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/Nothing was loaded: README\.md: not a recognised export file/);
    expect(await prisma.importRun.count()).toBe(0);
  });
});
