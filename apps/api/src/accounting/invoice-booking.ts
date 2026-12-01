/**
 * Turns one resolved invoice or credit note into a journal entry draft (pure; no database).
 * Amounts are signed: positive = debit, negative = credit. Credit notes carry negative amounts in the
 * export, so the same lines automatically land on the opposite sides (R-0, O-6).
 */
import type { StgFxRate, StgInvoice, StgPartner } from "../generated/prisma/client.js";
import type { Staged } from "../validation/types.js";
import { formatRate, rateOn, toEurCents } from "./fx.js";
import { ACCOUNTS, expenseRule, revenueRule, type RuleOutcome } from "./rules.js";

export interface LineDraft {
  account: string;
  /** EUR cents, positive = debit, negative = credit. Never 0. */
  amountCents: bigint;
  partnerNo: string | null;
  currency: string;
  originalCents: bigint | null;
  fxRateScaled: bigint | null;
  fxRateDate: Date | null;
  ruleNote: string;
  /** Payment lines: the invoice this line settles. Null elsewhere. */
  documentNo: string | null;
}

export interface EntryDraft {
  entryType: "invoice" | "credit_note" | "reversal" | "payment" | "bank_fee" | "refund";
  documentNo: string;
  partnerNo: string | null;
  postingDate: Date;
  documentDate: Date;
  description: string;
  ruleId: string;
  sourceRowId: bigint;
  reversesEntryId: bigint | null;
  /** The finance-lead decision that caused this entry (S8), if any. */
  decisionId?: bigint | null;
  lines: LineDraft[];
}

const eur = (cents: bigint) => (Number(cents) / 100).toFixed(2);

export interface BookingContext {
  fxRates: Map<string, Staged<StgFxRate>[]>;
  /** Account numbers in the customer's chart of accounts. */
  chart: ReadonlySet<string>;
}

/**
 * R-0 / O-1 / O-2 / O-3 / O-4 / O-5. `postingDate` defaults to the invoice date; corrections from a
 * later export pass that export's date (O-7).
 */
export function draftInvoiceEntry(
  { value: inv, ref }: Staged<StgInvoice>,
  partner: StgPartner,
  ctx: BookingContext,
  postingDate: Date = inv.invoiceDate,
): RuleOutcome<EntryDraft> {
  const outgoing = inv.invoiceNo.startsWith("RE-");

  // O-5: convert gross and VAT; net is the remainder so the entry always balances.
  let gross = inv.grossCents;
  let vat = inv.vatCents;
  let fx: { rate: bigint; date: Date } | null = null;
  if (inv.currency !== "EUR") {
    const rate = rateOn(ctx.fxRates.get(inv.currency), inv.invoiceDate);
    if (!rate) {
      return { ok: false, ruleId: "BOOKING_NO_FX_RATE", message: `no ${inv.currency} rate on or before ${inv.invoiceDate.toISOString().slice(0, 10)} (O-5)` };
    }
    fx = { rate: rate.value.ratePerEurScaled, date: rate.value.date };
    gross = toEurCents(gross, fx.rate);
    vat = toEurCents(vat, fx.rate);
  }
  // O-4: gross and VAT as stated; net = gross - VAT (may differ from the stated net by a cent).
  const net = gross - vat;
  const statedNetOriginal = inv.netCents;
  const netOriginal = inv.grossCents - inv.vatCents;
  const o4 = netOriginal !== statedNetOriginal
    ? `; O-4 net = gross − VAT (stated net ${eur(statedNetOriginal)} differs by ${eur(netOriginal - statedNetOriginal)})`
    : "";
  const o5 = fx
    ? `; O-5 ${inv.currency}→EUR at ${formatRate(fx.rate)} of ${fx.date.toISOString().slice(0, 10)}` +
      (fx.date.getTime() !== inv.invoiceDate.getTime() ? " (last rate before the invoice date)" : "")
    : "";

  const line = (account: string, amount: bigint, original: bigint, note: string, partnerNo: string | null = null): LineDraft => ({
    account, amountCents: amount, partnerNo, currency: inv.currency,
    originalCents: fx ? original : null, fxRateScaled: fx?.rate ?? null, fxRateDate: fx?.date ?? null, ruleNote: note,
    documentNo: null,
  });

  let lines: LineDraft[];
  let ruleId: string;
  if (outgoing) {
    const r = revenueRule(partner.country, inv.vatRatePercent);
    if (!r.ok) return r;
    ruleId = "O-1";
    lines = [
      line(ACCOUNTS.receivables, gross, inv.grossCents, `R-0 receivable ${inv.partnerNo}${o5}`, inv.partnerNo),
      line(r.value.revenueAccount, -net, -netOriginal, `${r.value.note}${o4}${o5}`),
      ...(r.value.vatAccount ? [line(r.value.vatAccount, -vat, -inv.vatCents, `R-0 output VAT ${inv.vatRatePercent} %${o5}`)] : []),
    ];
  } else {
    const r = expenseRule(inv.description, inv.vatRatePercent);
    if (!r.ok) return r;
    ruleId = "O-1";
    lines = [
      line(r.value.expenseAccount, net, netOriginal, `O-1 expense "${inv.description}"${o4}${o5}`),
      line(r.value.vatAccount, vat, inv.vatCents, `O-2 input VAT 19 %${o5}`),
      line(ACCOUNTS.payables, -gross, -inv.grossCents, `R-0 payable ${inv.partnerNo}${o5}`, inv.partnerNo),
    ];
  }
  lines = lines.filter((l) => l.amountCents !== 0n);

  const missing = [...new Set(lines.map((l) => l.account))].filter((a) => !ctx.chart.has(a));
  if (missing.length) {
    return { ok: false, ruleId: "BOOKING_ACCOUNT_NOT_IN_CHART", message: `account(s) ${missing.join(", ")} not in the loaded chart of accounts` };
  }
  if (lines.length < 2) {
    return { ok: false, ruleId: "BOOKING_EMPTY", message: "invoice has no amounts to book" };
  }

  return {
    ok: true,
    value: {
      entryType: inv.kind === "credit_note" ? "credit_note" : "invoice",
      documentNo: inv.invoiceNo,
      partnerNo: inv.partnerNo,
      postingDate,
      documentDate: inv.invoiceDate,
      description: `${inv.kind === "credit_note" ? "Credit note" : "Invoice"} ${inv.invoiceNo} ${inv.partnerNo} ${partner.name}: ${inv.description}`,
      ruleId,
      sourceRowId: ref.sourceRowId,
      reversesEntryId: null,
      lines,
    },
  };
}

export interface BookedEntry {
  id: bigint;
  documentNo: string;
  partnerNo: string | null;
  documentDate: Date;
  lines: { account: string; debitCents: bigint; creditCents: bigint; partnerNo: string | null; currency: string; originalCents: bigint | null; fxRateScaled: bigint | null; fxRateDate: Date | null; documentNo: string | null }[];
}

/**
 * Cancels a booked entry line by line. `sourceRowId` is the row that caused the reversal.
 * O-7 for corrections from a later export; D-035 when the decision that caused the entry was withdrawn.
 */
export function draftReversal(entry: BookedEntry, postingDate: Date, sourceRowId: bigint, reason: string, decisionId: bigint | null = null): EntryDraft {
  return {
    decisionId,
    entryType: "reversal",
    documentNo: entry.documentNo,
    partnerNo: entry.partnerNo,
    postingDate,
    documentDate: entry.documentDate,
    description: `Reversal of entry #${entry.id} (${entry.documentNo}): ${reason}`,
    ruleId: decisionId === null ? "O-7" : "D-035",
    sourceRowId,
    reversesEntryId: entry.id,
    lines: entry.lines.map((l) => ({
      account: l.account,
      amountCents: l.creditCents - l.debitCents,
      partnerNo: l.partnerNo,
      currency: l.currency,
      originalCents: l.originalCents === null ? null : -l.originalCents,
      fxRateScaled: l.fxRateScaled,
      fxRateDate: l.fxRateDate,
      ruleNote: decisionId === null ? `O-7 reversal of entry #${entry.id}` : `D-035 reversal of entry #${entry.id}: decision #${decisionId} withdrawn`,
      documentNo: l.documentNo,
    })),
  };
}
