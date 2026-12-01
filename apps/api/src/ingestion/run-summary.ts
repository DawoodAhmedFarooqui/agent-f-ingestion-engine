import type { BookingSummary, PaymentSummary } from "../accounting/accounting.service.js";
import type { ValidationSummary } from "../validation/validation.service.js";
import type { FileKind } from "./source-files.js";

export interface FileSummary {
  fileName: string;
  kind: FileKind;
  sha256: string;
  /** loaded: new content, stored now. skipped: these exact bytes were loaded before. */
  status: "loaded" | "skipped";
  sourceFileId: number;
  /** For skipped files: the run that first loaded this content. */
  firstLoadedInRun?: number;
  encoding?: string;
  /** Data rows in the file (header excluded). */
  rows: number;
  /** Rows that parsed and were written to staging. */
  staged: number;
  /** Rows that could not be parsed; each is an issue linked to its source row. */
  rowErrors: number;
}

export interface RunSummary {
  runId: number;
  files: FileSummary[];
  /** Result of validating all staging data at the end of the run. */
  validation?: ValidationSummary;
  /** Result of booking the resolved invoices and credit notes. */
  booking?: BookingSummary;
  /** Result of booking bank transactions and analysing what is still open per invoice. */
  payments?: PaymentSummary;
}

/** Plain-text table for the CLI. */
export function formatRunSummary(s: RunSummary): string {
  const header = ["file", "kind", "status", "rows", "staged", "row errors"];
  const body = s.files.map((f) => [
    f.fileName,
    f.kind,
    f.status === "skipped" ? `skipped (already loaded in run #${f.firstLoadedInRun})` : "loaded",
    String(f.rows),
    String(f.staged),
    String(f.rowErrors),
  ]);
  const widths = header.map((h, i) => Math.max(h.length, ...body.map((r) => r[i].length)));
  const numeric = [false, false, false, true, true, true];
  const line = (cells: string[]) =>
    "  " + cells.map((c, i) => (numeric[i] ? c.padStart(widths[i]) : c.padEnd(widths[i]))).join("  ").trimEnd();

  const loaded = s.files.filter((f) => f.status === "loaded").length;
  const rowErrors = s.files.reduce((n, f) => n + f.rowErrors, 0);
  return [
    `Import run #${s.runId} succeeded: ${loaded} file(s) loaded, ${s.files.length - loaded} skipped.`,
    line(header),
    ...body.map(line),
    rowErrors > 0
      ? `${rowErrors} row(s) could not be read. They are stored as source rows and listed as issues (rule PARSE_ROW_INVALID).`
      : "Every row was read.",
    ...(s.validation ? ["", formatValidation(s.validation)] : []),
    ...(s.booking ? ["", formatBooking(s.booking)] : []),
    ...(s.payments ? ["", formatPayments(s.payments)] : []),
  ].join("\n");
}

function formatPayments(p: PaymentSummary): string {
  return [
    `Booking of bank transactions: ${p.payments} payments, ${p.bankFees} bank fees, ${p.refunds} refunds booked; ` +
      `${p.unchanged} unchanged; ${p.notBooked} not booked (error issues, e.g. unidentified payers)` +
      (p.reversed ? `; ${p.reversed} reversed because their decision was withdrawn.` : "."),
    `  Open differences per invoice: ${p.partial} part-paid, ${p.overpaid} overpaid, ${p.fxDifferences} exchange-rate differences ` +
      "(warnings; they stay open on the partner account).",
  ].join("\n");
}

function formatBooking(b: BookingSummary): string {
  return [
    `Booking of invoices and credit notes: ${b.booked} booked, ${b.corrected} corrected (reversed and rebooked), ` +
      `${b.unchanged} unchanged, ${b.notBooked} not booked.`,
    `  Journal now holds ${b.entriesTotal} invoice, credit-note and reversal entries; every entry balances (enforced by the database).`,
    ...(b.notBooked > 0 ? ["  Invoices that could not be booked are listed as error issues (rules BOOKING_*)."] : []),
  ].join("\n");
}

function formatValidation(v: ValidationSummary): string {
  const width = Math.max(4, ...v.rules.map((r) => r.ruleId.length));
  return [
    `Validation of all loaded data: ${v.partners} partners, ${v.invoices} invoices and ${v.bankTransactions} bank transactions usable; ` +
      `${v.excluded} item(s) excluded until decided.`,
    v.rules.length ? `  ${"rule".padEnd(width)}  severity  count` : "  No findings.",
    ...v.rules.map((r) => `  ${r.ruleId.padEnd(width)}  ${r.severity.padEnd(8)}  ${String(r.count).padStart(5)}`),
  ].join("\n");
}
