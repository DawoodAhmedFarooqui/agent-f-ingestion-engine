/**
 * Regression checks against the real export (D-009): the counts below were observed while
 * profiling the data. A changed count means "investigate", not necessarily "bug".
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { decodeExportFile } from "../src/parse/primitives.js";
import {
  type ParsedFile,
  parseBankTransactions,
  parseChartOfAccounts,
  parseFxRates,
  parseInvoices,
  parsePartners,
} from "../src/parse/records.js";

const EXPORT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../export");

async function load(name: string) {
  return decodeExportFile(await readFile(path.join(EXPORT_DIR, name)));
}

function errorsOf(file: ParsedFile<unknown>) {
  return file.rows.filter((r) => !r.result.ok);
}

describe("real export files", () => {
  it("partners.csv is Windows-1252 and all 161 rows parse", async () => {
    const { text, encoding } = await load("partners.csv");
    expect(encoding).toBe("windows-1252");
    const file = parsePartners(text);
    expect(file.rows).toHaveLength(161);
    expect(errorsOf(file)).toEqual([]);
    const k1 = file.rows.find((r) => r.result.ok && r.result.value.partnerNo === "K00001");
    expect(k1?.result.ok && k1.result.value.name).toBe("Müller Technik KG");
  });

  it("invoices.csv: 1732 rows, 156 with ISO dates, no syntax errors", async () => {
    const { text, encoding } = await load("invoices.csv");
    expect(encoding).toBe("utf-8");
    const file = parseInvoices(text);
    expect(file.rows).toHaveLength(1732);
    expect(errorsOf(file)).toEqual([]);
    expect(file.rows.filter((r) => r.result.ok && r.result.value.invoiceDateFormat === "ISO")).toHaveLength(156);
    expect(file.rows.at(-1)?.rowNumber).toBe(1733);
  });

  it("invoices_delta_2026-10-31.csv: 145 rows, no syntax errors", async () => {
    const file = parseInvoices((await load("invoices_delta_2026-10-31.csv")).text, "invoices_delta");
    expect(file.rows).toHaveLength(145);
    expect(errorsOf(file)).toEqual([]);
  });

  it("bank_transactions.json: 1362 transactions, 38 in USD, no syntax errors", async () => {
    const file = parseBankTransactions((await load("bank_transactions.json")).text);
    expect(file.statement.currency).toBe("EUR");
    expect(file.rows).toHaveLength(1362);
    expect(errorsOf(file)).toEqual([]);
    expect(file.rows.filter((r) => r.result.ok && r.result.value.currency === "USD")).toHaveLength(38);
  });

  it("fx_rates.csv: 234 USD rates", async () => {
    const file = parseFxRates((await load("fx_rates.csv")).text);
    expect(file.rows).toHaveLength(234);
    expect(errorsOf(file)).toEqual([]);
    expect(file.rows[0].result).toEqual({ ok: true, value: { date: "2026-01-01", currency: "USD", ratePerEurScaled: 1088900 } });
  });

  it("chart_of_accounts.csv: 25 accounts", async () => {
    const file = parseChartOfAccounts((await load("chart_of_accounts.csv")).text);
    expect(file.rows).toHaveLength(25);
    expect(errorsOf(file)).toEqual([]);
  });
});
