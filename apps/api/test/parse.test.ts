import { describe, expect, it } from "vitest";
import { parseCsv } from "../src/parse/csv.js";
import {
  decodeExportFile,
  parseDate,
  parseGermanAmount,
  parsePlainAmount,
  parseScaledDecimal,
} from "../src/parse/primitives.js";
import {
  INVOICE_HEADER,
  parseBankTransactions,
  parseInvoices,
  parsePartners,
  PARTNER_HEADER,
} from "../src/parse/records.js";
import { extractInvoiceReferences } from "../src/parse/references.js";

describe("parseGermanAmount", () => {
  it.each([
    ["1.234,56", 123456],
    ["234,56", 23456],
    ["0,00", 0],
    ["-0,00", 0],
    ["-10.975,84", -1097584],
    ["1.000.000,01", 100000001],
    ["1234,56", 123456],
  ])("%s -> %i cents", (s, cents) => {
    expect(parseGermanAmount(s)).toBe(cents);
    expect(Object.is(parseGermanAmount(s), -0)).toBe(false);
  });

  it.each(["1,5", "1.234", "1234.56", "1.23,45", "12.3456,00", "", "abc", "1,234", "+1,00"])("rejects %j", (s) => {
    expect(parseGermanAmount(s)).toBeNull();
  });

  it("does not suffer float rounding (0.1 + 0.2 style)", () => {
    expect(parseGermanAmount("8.269,69")).toBe(826969);
    expect(parseGermanAmount("1.155,78")).toBe(115578);
  });
});

describe("parsePlainAmount", () => {
  it.each([
    ["4735.55", 473555],
    ["-388.84", -38884],
    ["0.00", 0],
  ])("%s -> %i", (s, cents) => expect(parsePlainAmount(s)).toBe(cents));

  it.each(["4735.5", "4,735.55", "4735", "1e3"])("rejects %j", (s) => expect(parsePlainAmount(s)).toBeNull());
});

describe("parseScaledDecimal", () => {
  it("scales FX rates exactly", () => {
    expect(parseScaledDecimal("1.0889", 6)).toBe(1088900);
    expect(parseScaledDecimal("1", 6)).toBe(1000000);
  });
  it("rejects too many decimals or bad input", () => {
    expect(parseScaledDecimal("1.0000001", 6)).toBeNull();
    expect(parseScaledDecimal("-1.2", 6)).toBeNull();
    expect(parseScaledDecimal("1,2", 6)).toBeNull();
  });
});

describe("parseDate", () => {
  it("accepts both formats found in the export and records which one", () => {
    expect(parseDate("17.03.2026")).toEqual({ iso: "2026-03-17", format: "DE" });
    expect(parseDate("2026-03-17")).toEqual({ iso: "2026-03-17", format: "ISO" });
  });
  it.each(["31.02.2026", "2026-13-01", "1.3.2026", "17/03/2026", "", "2026-02-29"])("rejects %j", (s) => {
    expect(parseDate(s)).toBeNull();
  });
  it("accepts a real leap day", () => expect(parseDate("29.02.2028")?.iso).toBe("2028-02-29"));
});

describe("decodeExportFile", () => {
  it("reads UTF-8 and strips a byte-order mark", () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("Müller")]);
    expect(decodeExportFile(bytes)).toEqual({ text: "Müller", encoding: "utf-8" });
  });
  it("falls back to Windows-1252 when the bytes are not valid UTF-8", () => {
    const bytes = new Uint8Array([0x4d, 0xfc, 0x6c, 0x6c, 0x65, 0x72, 0x20, 0x47, 0x72, 0x6f, 0xdf]); // "Müller Groß"
    expect(decodeExportFile(bytes)).toEqual({ text: "Müller Groß", encoding: "windows-1252" });
  });
});

describe("parseCsv", () => {
  it("keeps physical line numbers and raw text, handles CRLF and blank lines", () => {
    const recs = parseCsv("a;b\r\n1;2\r\n\r\n3;4\r\n", ";");
    expect(recs).toEqual([
      { lineNumber: 1, raw: "a;b", fields: ["a", "b"] },
      { lineNumber: 2, raw: "1;2", fields: ["1", "2"] },
      { lineNumber: 4, raw: "3;4", fields: ["3", "4"] },
    ]);
  });
  it("handles quoted fields with delimiters, escaped quotes and newlines", () => {
    const recs = parseCsv('x,y\n"a,b","say ""hi"""\n"multi\nline",z\nlast,1', ",");
    expect(recs.map((r) => r.fields)).toEqual([["x", "y"], ["a,b", 'say "hi"'], ["multi\nline", "z"], ["last", "1"]]);
    expect(recs.map((r) => r.lineNumber)).toEqual([1, 2, 3, 5]);
  });
  it("keeps empty fields", () => {
    expect(parseCsv("a,,c", ",")[0].fields).toEqual(["a", "", "c"]);
  });
  it("rejects an unterminated quote", () => {
    expect(() => parseCsv('a\n"open', ",")).toThrow(/Unterminated/);
  });
});

describe("parseInvoices", () => {
  const header = INVOICE_HEADER.join(";");

  it("parses a credit note in German format", () => {
    const text = `${header}\r\nRE-2026-01653;K00006;13.04.2026;27.04.2026;EUR;-10.975,84;19;-2.085,41;-13.061,25;Gutschrift;Werkzeugsatz Profi;open\r\n`;
    const [row] = parseInvoices(text).rows;
    expect(row.rowNumber).toBe(2);
    expect(row.result).toEqual({
      ok: true,
      value: {
        invoiceNo: "RE-2026-01653", partnerNo: "K00006", invoiceDate: "2026-04-13", invoiceDateFormat: "DE",
        dueDate: "2026-04-27", currency: "EUR", netCents: -1097584, vatRatePercent: 19, vatCents: -208541,
        grossCents: -1306125, kind: "credit_note", description: "Werkzeugsatz Profi", status: "open",
      },
    });
  });

  it("does not apply business rules: a 1-cent rounding difference parses fine", () => {
    const text = `${header}\nRE-2026-00982;K00014;06.07.2026;05.08.2026;EUR;2.298,48;19;436,71;2.735,20;Rechnung;x;open`;
    expect(parseInvoices(text).rows[0].result.ok).toBe(true);
  });

  it("reports every bad field of a row instead of stopping at the first", () => {
    const text = `${header}\nXX-1;K1;31.02.2026;01.01.2026;euro;1,5;19;0,00;1,50;Rechnung;x;paid`;
    const { result } = parseInvoices(text).rows[0];
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors).toHaveLength(6);
  });

  it("flags a row with the wrong number of fields", () => {
    const { result } = parseInvoices(`${header}\nRE-2026-00001;K00001`).rows[0];
    expect(result).toEqual({ ok: false, errors: ["expected 12 fields, found 2"] });
  });

  it("rejects the whole file when the header does not match", () => {
    expect(() => parseInvoices("Nr;Partner\nRE-1;K1")).toThrow(/unexpected header/);
  });
});

describe("parsePartners", () => {
  it("trims names but records that they were trimmed, and maps empty fields to null", () => {
    const text = `${PARTNER_HEADER.join(",")}\nK00161,Hoffmann Service GmbH ,customer,,n/a,DE66784035631200247506,a@b.example,Emma Fischer,,02.02.2026`;
    const { result } = parsePartners(text).rows[0];
    expect(result.ok && result.value).toMatchObject({
      name: "Hoffmann Service GmbH", nameWasTrimmed: true, country: null, vatId: "n/a", city: null,
      createdDate: "2026-02-02",
    });
  });
});

describe("parseBankTransactions", () => {
  const doc = (tx: object[]) => JSON.stringify({ account_iban: "DE00", currency: "EUR", transactions: tx });
  const tx = {
    id: "TX001302", booking_date: "2026-06-08", value_date: "2026-06-10", amount: "-10.74", currency: "EUR",
    counterparty_name: "Sparkasse Nord", counterparty_iban: "", reference: "Kontoführung",
  };

  it("parses a transaction and keeps the original JSON as raw text", () => {
    const parsed = parseBankTransactions(doc([tx]));
    expect(parsed.statement).toEqual({ accountIban: "DE00", currency: "EUR" });
    expect(parsed.rows[0]).toMatchObject({ rowNumber: 1, raw: JSON.stringify(tx) });
    expect(parsed.rows[0].result).toMatchObject({ ok: true, value: { amountCents: -1074, counterpartyIban: null } });
  });

  it("reports missing fields as a row error", () => {
    const { amount: _omit, ...broken } = tx;
    expect(parseBankTransactions(doc([broken])).rows[0].result).toEqual({
      ok: false,
      errors: ["missing or non-text fields: amount"],
    });
  });

  it("rejects a document with the wrong shape", () => {
    expect(() => parseBankTransactions("[]")).toThrow(/expected an object/);
  });
});

describe("extractInvoiceReferences", () => {
  it.each([
    ["RE-2026-00041", ["RE-2026-00041"]],
    ["RE2026-00277", ["RE-2026-00277"]],
    ["Zahlung RE-2026-00478 danke", ["RE-2026-00478"]],
    ["Zahlung RE2026-00823 danke", ["RE-2026-00823"]],
    ["RE-2026-00533 + RE-2026-00791", ["RE-2026-00533", "RE-2026-00791"]],
    ["ER-L00124-01377", ["ER-L00124-01377"]],
    ["RE-2026-00001 RE2026-00001", ["RE-2026-00001"]],
    ["Kontoführung", []],
    ["Rechnung", []],
    ["Rückerstattung Gutschrift", []],
    ["XRE-2026-00001", []],
  ])("%j", (reference, expected) => {
    expect(extractInvoiceReferences(reference).map((r) => r.invoiceNo)).toEqual(expected);
  });

  it("keeps the raw text so normalisation is visible", () => {
    expect(extractInvoiceReferences("RE2026-00277")).toEqual([{ raw: "RE2026-00277", invoiceNo: "RE-2026-00277" }]);
  });
});
