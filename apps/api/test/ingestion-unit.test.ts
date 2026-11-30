import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { formatRunSummary } from "../src/ingestion/run-summary.js";
import { InputError, kindOfFile, resolveInputFiles } from "../src/ingestion/source-files.js";
import { bankTransactionRow, invoiceRow, isoDay } from "../src/ingestion/staging.js";

describe("kindOfFile", () => {
  it.each([
    ["partners.csv", "partners"],
    ["invoices.csv", "invoices"],
    ["invoices_delta_2026-10-31.csv", "invoices"],
    ["bank_transactions.json", "bank_transactions"],
    ["fx_rates.csv", "fx_rates"],
    ["chart_of_accounts.csv", "chart_of_accounts"],
    ["README.md", null],
    ["invoices.json", null],
    ["my_partners.csv", null],
  ])("%s -> %s", (name, kind) => expect(kindOfFile(name)).toBe(kind));
});

describe("resolveInputFiles", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "ingest-input-"));
    for (const name of ["invoices_delta_2026-10-31.csv", "bank_transactions.json", "invoices.csv", "partners.csv", "README.md"]) {
      await writeFile(path.join(dir, name), name);
    }
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("expands a directory, ignores non-export files and orders reproducibly (base invoices before delta)", async () => {
    const files = await resolveInputFiles([dir], "/");
    expect(files.map((f) => f.fileName)).toEqual([
      "partners.csv", "invoices.csv", "invoices_delta_2026-10-31.csv", "bank_transactions.json",
    ]);
    expect(files[0].sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(files[0].bytes.toString()).toBe("partners.csv");
  });

  it("resolves relative paths against the given base directory and removes duplicates", async () => {
    const files = await resolveInputFiles(["partners.csv", "./partners.csv", dir], dir);
    expect(files.filter((f) => f.fileName === "partners.csv")).toHaveLength(1);
  });

  it("refuses an explicitly named file it does not recognise", async () => {
    await expect(resolveInputFiles([path.join(dir, "README.md")], "/")).rejects.toThrow(InputError);
  });

  it("refuses a missing path and empty input", async () => {
    await expect(resolveInputFiles(["nope.csv"], dir)).rejects.toThrow(/no such file/);
    await expect(resolveInputFiles([], dir)).rejects.toThrow(/no files given/);
  });
});

describe("staging mappers", () => {
  it("store dates as UTC midnight and amounts as bigint cents, unchanged", () => {
    expect(isoDay("2026-03-17").toISOString()).toBe("2026-03-17T00:00:00.000Z");
    const row = invoiceRow(
      {
        invoiceNo: "RE-2026-01653", partnerNo: "K00006", invoiceDate: "2026-04-13", invoiceDateFormat: "DE",
        dueDate: "2026-04-27", currency: "EUR", netCents: -1097584, vatRatePercent: 19, vatCents: -208541,
        grossCents: -1306125, kind: "credit_note", description: "Werkzeugsatz Profi", status: "open",
      },
      42n,
    );
    expect(row).toMatchObject({ sourceRowId: 42n, netCents: -1097584n, vatCents: -208541n, grossCents: -1306125n, kind: "credit_note" });
    expect(
      bankTransactionRow(
        {
          transactionId: "TX1", bookingDate: "2026-06-08", valueDate: "2026-06-10", amountCents: -1074, currency: "EUR",
          counterpartyName: "Sparkasse Nord", counterpartyIban: null, reference: "Kontoführung",
        },
        7n,
      ),
    ).toMatchObject({ amountCents: -1074n, counterpartyIban: null, sourceRowId: 7n });
  });
});

describe("formatRunSummary", () => {
  it("shows loaded and skipped files and the row-error count", () => {
    const text = formatRunSummary({
      runId: 3,
      files: [
        { fileName: "partners.csv", kind: "partners", sha256: "x", status: "skipped", sourceFileId: 1, firstLoadedInRun: 1, rows: 0, staged: 0, rowErrors: 0 },
        { fileName: "invoices.csv", kind: "invoices", sha256: "y", status: "loaded", sourceFileId: 2, rows: 3, staged: 2, rowErrors: 1 },
      ],
    });
    expect(text).toContain("Import run #3 succeeded: 1 file(s) loaded, 1 skipped.");
    expect(text).toContain("skipped (already loaded in run #1)");
    expect(text).toContain("1 row(s) could not be read");
  });
});
