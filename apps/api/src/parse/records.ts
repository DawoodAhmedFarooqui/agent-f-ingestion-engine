/**
 * Turns the export files into typed records, one parser per file kind.
 *
 * - A wrong header means the columns cannot be mapped: the whole file is rejected (throws).
 * - A malformed field is a row-level problem: the row comes back with ok=false and a list of
 *   errors, so it can be reported as an issue instead of silently dropped.
 *
 * These parsers only check syntax. Business checks (net + VAT = gross, duplicates, unknown
 * partners, valid VAT ids) belong to validation, not here.
 */
import { parseCsv } from "./csv.js";
import { type DateFormat, parseDate, parseGermanAmount, parsePlainAmount, parseScaledDecimal } from "./primitives.js";

/** FX rates are stored as integers scaled by 10^6 (1.0889 -> 1088900). */
export const FX_RATE_SCALE = 6;

export interface ParsedRow<T> {
  /** 1-based line number (CSV) or position in the transactions array (bank JSON). */
  rowNumber: number;
  /** Row exactly as received; JSON records are re-serialised with JSON.stringify. */
  raw: string;
  result: { ok: true; value: T } | { ok: false; errors: string[] };
}

export interface ParsedFile<T> {
  /** Header line, when the file has one (CSV). Kept so it can be stored as source row 1. */
  header?: { rowNumber: number; raw: string };
  rows: ParsedRow<T>[];
}

/** Collects field errors for one row instead of stopping at the first. */
class RowReader {
  readonly errors: string[] = [];
  constructor(private readonly fields: Record<string, string>) {}

  text(col: string): string {
    return this.fields[col];
  }
  required(col: string): string {
    const v = this.fields[col].trim();
    if (v === "") this.errors.push(`${col} is empty`);
    return v;
  }
  optional(col: string): string | null {
    const v = this.fields[col].trim();
    return v === "" ? null : v;
  }
  oneOf<T extends string>(col: string, allowed: readonly T[]): T {
    const v = this.fields[col];
    if (!allowed.includes(v as T)) this.errors.push(`${col} "${v}" is not one of ${allowed.join(", ")}`);
    return v as T;
  }
  pattern(col: string, re: RegExp, what: string): string {
    const v = this.fields[col];
    if (!re.test(v)) this.errors.push(`${col} "${v}" is not ${what}`);
    return v;
  }
  date(col: string): { iso: string; format: DateFormat } {
    const v = parseDate(this.fields[col]);
    if (!v) this.errors.push(`${col} "${this.fields[col]}" is not a valid date (DD.MM.YYYY or YYYY-MM-DD)`);
    return v ?? { iso: "", format: "ISO" };
  }
  amount(col: string, parse: (s: string) => number | null): number {
    const v = parse(this.fields[col]);
    if (v === null) this.errors.push(`${col} "${this.fields[col]}" is not a valid amount`);
    return v ?? 0;
  }
  integer(col: string): number {
    const v = this.fields[col];
    if (!/^\d+$/.test(v)) this.errors.push(`${col} "${v}" is not a whole number`);
    return Number(v);
  }
  finish<T>(value: T): ParsedRow<T>["result"] {
    return this.errors.length ? { ok: false, errors: this.errors } : { ok: true, value };
  }
}

function parseDelimited<T>(
  text: string,
  delimiter: string,
  expectedHeader: readonly string[],
  fileLabel: string,
  build: (r: RowReader) => T,
): ParsedFile<T> {
  const [header, ...records] = parseCsv(text, delimiter);
  if (!header || header.fields.join("|") !== expectedHeader.join("|")) {
    throw new Error(
      `${fileLabel}: unexpected header "${header?.raw ?? ""}"; expected "${expectedHeader.join(delimiter)}"`,
    );
  }
  const rows = records.map((rec): ParsedRow<T> => {
    if (rec.fields.length !== expectedHeader.length) {
      return {
        rowNumber: rec.lineNumber,
        raw: rec.raw,
        result: { ok: false, errors: [`expected ${expectedHeader.length} fields, found ${rec.fields.length}`] },
      };
    }
    const reader = new RowReader(Object.fromEntries(expectedHeader.map((col, i) => [col, rec.fields[i]])));
    const value = build(reader);
    return { rowNumber: rec.lineNumber, raw: rec.raw, result: reader.finish(value) };
  });
  return { header: { rowNumber: header.lineNumber, raw: header.raw }, rows };
}

// ---------------------------------------------------------------- partners.csv

export interface PartnerRecord {
  partnerNo: string;
  /** Name with surrounding whitespace removed; nameWasTrimmed records that the raw value had some. */
  name: string;
  nameWasTrimmed: boolean;
  type: "customer" | "supplier";
  /** ISO country code; null when the export left it empty. */
  country: string | null;
  /** As exported, unvalidated (the export contains "n/a" and "DE12345"). */
  vatId: string | null;
  iban: string | null;
  email: string | null;
  contactPerson: string | null;
  city: string | null;
  createdDate: string;
}

export const PARTNER_HEADER = [
  "partner_no", "name", "type", "country", "vat_id", "iban", "email", "contact_person", "city", "created",
] as const;

export function parsePartners(text: string): ParsedFile<PartnerRecord> {
  return parseDelimited(text, ",", PARTNER_HEADER, "partners.csv", (r) => {
    const rawName = r.text("name");
    const country = r.optional("country");
    if (country !== null && !/^[A-Z]{2}$/.test(country)) r.errors.push(`country "${country}" is not a 2-letter code`);
    return {
      partnerNo: r.pattern("partner_no", /^[KL]\d{5}$/, "a partner number (K00001 / L00101)"),
      name: rawName.trim(),
      nameWasTrimmed: rawName !== rawName.trim(),
      type: r.oneOf("type", ["customer", "supplier"] as const),
      country,
      vatId: r.optional("vat_id"),
      iban: r.optional("iban"),
      email: r.optional("email"),
      contactPerson: r.optional("contact_person"),
      city: r.optional("city"),
      createdDate: r.date("created").iso,
    };
  });
}

// ---------------------------------------------------------------- invoices*.csv

export interface InvoiceRecord {
  invoiceNo: string;
  partnerNo: string;
  invoiceDate: string;
  invoiceDateFormat: DateFormat;
  dueDate: string;
  currency: string;
  netCents: number;
  vatRatePercent: number;
  vatCents: number;
  grossCents: number;
  kind: "invoice" | "credit_note";
  description: string;
  status: "open" | "corrected";
}

export const INVOICE_HEADER = [
  "Rechnungsnr", "Partnernr", "Datum", "Faellig", "Waehrung", "Netto", "USt-Satz", "USt", "Brutto", "Art",
  "Beschreibung", "Status",
] as const;

export function parseInvoices(text: string, fileLabel = "invoices.csv"): ParsedFile<InvoiceRecord> {
  return parseDelimited(text, ";", INVOICE_HEADER, fileLabel, (r) => {
    const invoiceDate = r.date("Datum");
    return {
      invoiceNo: r.pattern("Rechnungsnr", /^(RE-\d{4}-\d{5}|ER-L\d{5}-\d{5})$/, "an invoice number"),
      partnerNo: r.pattern("Partnernr", /^[KL]\d{5}$/, "a partner number"),
      invoiceDate: invoiceDate.iso,
      invoiceDateFormat: invoiceDate.format,
      dueDate: r.date("Faellig").iso,
      currency: r.pattern("Waehrung", /^[A-Z]{3}$/, "a 3-letter currency code"),
      netCents: r.amount("Netto", parseGermanAmount),
      vatRatePercent: r.integer("USt-Satz"),
      vatCents: r.amount("USt", parseGermanAmount),
      grossCents: r.amount("Brutto", parseGermanAmount),
      kind: r.oneOf("Art", ["Rechnung", "Gutschrift"] as const) === "Gutschrift" ? "credit_note" : "invoice",
      description: r.text("Beschreibung"),
      status: r.oneOf("Status", ["open", "corrected"] as const),
    };
  });
}

// ---------------------------------------------------------------- bank_transactions.json

export interface BankStatement {
  accountIban: string;
  currency: string;
}

export interface BankTransactionRecord {
  transactionId: string;
  bookingDate: string;
  valueDate: string;
  /** Signed: positive = money in, negative = money out. In the transaction's own currency. */
  amountCents: number;
  currency: string;
  counterpartyName: string;
  counterpartyIban: string | null;
  reference: string;
}

const BANK_FIELDS = [
  "id", "booking_date", "value_date", "amount", "currency", "counterparty_name", "counterparty_iban", "reference",
] as const;

export function parseBankTransactions(text: string): ParsedFile<BankTransactionRecord> & { statement: BankStatement } {
  const doc = JSON.parse(text) as unknown;
  if (
    typeof doc !== "object" || doc === null ||
    typeof (doc as Record<string, unknown>).account_iban !== "string" ||
    typeof (doc as Record<string, unknown>).currency !== "string" ||
    !Array.isArray((doc as Record<string, unknown>).transactions)
  ) {
    throw new Error("bank_transactions.json: expected an object with account_iban, currency and transactions[]");
  }
  const { account_iban, currency, transactions } = doc as {
    account_iban: string;
    currency: string;
    transactions: unknown[];
  };

  const rows = transactions.map((tx, i): ParsedRow<BankTransactionRecord> => {
    const raw = JSON.stringify(tx);
    const obj = (typeof tx === "object" && tx !== null ? tx : {}) as Record<string, unknown>;
    const missing = BANK_FIELDS.filter((f) => typeof obj[f] !== "string");
    if (missing.length) {
      return { rowNumber: i + 1, raw, result: { ok: false, errors: [`missing or non-text fields: ${missing.join(", ")}`] } };
    }
    const r = new RowReader(Object.fromEntries(BANK_FIELDS.map((f) => [f, obj[f] as string])));
    const value: BankTransactionRecord = {
      transactionId: r.required("id"),
      bookingDate: r.date("booking_date").iso,
      valueDate: r.date("value_date").iso,
      amountCents: r.amount("amount", parsePlainAmount),
      currency: r.pattern("currency", /^[A-Z]{3}$/, "a 3-letter currency code"),
      counterpartyName: r.text("counterparty_name").trim(),
      counterpartyIban: r.optional("counterparty_iban"),
      reference: r.text("reference"),
    };
    return { rowNumber: i + 1, raw, result: r.finish(value) };
  });
  return { statement: { accountIban: account_iban, currency }, rows };
}

// ---------------------------------------------------------------- fx_rates.csv

export interface FxRateRecord {
  date: string;
  currency: string;
  /** Units of `currency` per 1 EUR, scaled by 10^FX_RATE_SCALE. */
  ratePerEurScaled: number;
}

export const FX_HEADER = ["date", "currency", "rate"] as const;

export function parseFxRates(text: string): ParsedFile<FxRateRecord> {
  return parseDelimited(text, ",", FX_HEADER, "fx_rates.csv", (r) => {
    const rate = parseScaledDecimal(r.text("rate"), FX_RATE_SCALE);
    if (rate === null || rate === 0) r.errors.push(`rate "${r.text("rate")}" is not a positive decimal`);
    return {
      date: r.date("date").iso,
      currency: r.pattern("currency", /^[A-Z]{3}$/, "a 3-letter currency code"),
      ratePerEurScaled: rate ?? 0,
    };
  });
}

// ---------------------------------------------------------------- chart_of_accounts.csv

export interface AccountRecord {
  account: string;
  name: string;
  type: "asset" | "liability" | "revenue" | "expense";
}

export const ACCOUNT_HEADER = ["account", "name", "type"] as const;

export function parseChartOfAccounts(text: string): ParsedFile<AccountRecord> {
  return parseDelimited(text, ",", ACCOUNT_HEADER, "chart_of_accounts.csv", (r) => ({
    account: r.pattern("account", /^\d{4}$/, "a 4-digit account number"),
    name: r.required("name"),
    type: r.oneOf("type", ["asset", "liability", "revenue", "expense"] as const),
  }));
}
