/**
 * Bank transactions to journal entry drafts (pure; no database). Approved rules O-5, O-6, O-8, O-9, O-10:
 * - payments are matched only by the invoice numbers in their reference; never by amount or name similarity
 * - no tolerance and no automatic write-off: the full amount paid is booked; differences stay open
 * - foreign-currency differences and unidentified payments are NOT booked to accounts the chart does not
 *   have; they stay open and are reported (project owner, 30.11.2026)
 */
import type { StgBankTransaction, StgFxRate } from "../generated/prisma/client.js";
import { extractInvoiceReferences } from "../parse/references.js";
import type { Staged } from "../validation/types.js";
import { formatRate, rateOn, toEurCents } from "./fx.js";
import type { EntryDraft, LineDraft } from "./invoice-booking.js";
import { ACCOUNTS } from "./rules.js";

export const BANK_ACCOUNT = "1800";
export const BANK_FEE_ACCOUNT = "6855";

/** An invoice or credit note as it stands in the journal (active entry, not reversed). */
export interface BookedInvoice {
  documentNo: string;
  partnerNo: string;
  side: "receivable" | "payable";
  currency: string;
  /** Gross in the document currency, as invoiced (positive for invoices). */
  grossOriginalCents: bigint;
  /** Gross in EUR as booked on the receivable/payable line. */
  grossEurCents: bigint;
  sourceRowId: bigint;
}

export interface PaymentContext {
  invoices: Map<string, BookedInvoice>;
  /** Exact customer name -> customer numbers (O-6 refunds). */
  customersByName: Map<string, string[]>;
  /** IBAN -> partner number (O-10 check only; never used to match). */
  partnerByIban: Map<string, string>;
  fxRates: Map<string, Staged<StgFxRate>[]>;
  chart: ReadonlySet<string>;
  /** S8: unidentified payments the finance lead assigned to an invoice (transaction id -> invoice). */
  assignments?: ReadonlyMap<string, { invoiceNo: string; decisionId: bigint }>;
}

export interface PaymentNote {
  ruleId: string;
  severity: "error" | "warning";
  message: string;
}

export type PaymentPlan =
  | { ok: true; kind: "payment" | "bank_fee" | "refund"; draft: EntryDraft; notes: PaymentNote[] }
  | ({ ok: false } & PaymentNote);

const eur = (c: bigint) => (Number(c) / 100).toFixed(2);
const abs = (c: bigint) => (c < 0n ? -c : c);
const iso = (d: Date) => d.toISOString().slice(0, 10);

export function planPayment({ value: t, ref }: Staged<StgBankTransaction>, ctx: PaymentContext): PaymentPlan {
  const fail = (ruleId: string, message: string, severity: "error" | "warning" = "error"): PaymentPlan => ({ ok: false, ruleId, severity, message });

  // O-5: foreign-currency payments are converted at the booking-date rate, else the last earlier one.
  let fx: { rate: bigint; date: Date } | null = null;
  if (t.currency !== "EUR") {
    const r = rateOn(ctx.fxRates.get(t.currency), t.bookingDate);
    if (!r) return fail("PAYMENT_NO_FX_RATE", `no ${t.currency} rate on or before ${iso(t.bookingDate)} (O-5)`);
    fx = { rate: r.value.ratePerEurScaled, date: r.value.date };
  }
  const toEur = (c: bigint) => (fx ? toEurCents(c, fx.rate) : c);
  const fxNote = fx
    ? `; O-5 ${t.currency}→EUR at ${formatRate(fx.rate)} of ${iso(fx.date)}${fx.date.getTime() !== t.bookingDate.getTime() ? " (last rate before the booking date)" : ""}` +
      "; EUR value estimated: the statement shows only the original currency"
    : "";
  const line = (account: string, eurCents: bigint, originalCents: bigint, note: string, partnerNo: string | null = null, documentNo: string | null = null): LineDraft => ({
    account, amountCents: eurCents, partnerNo, currency: t.currency, originalCents: fx ? originalCents : null,
    fxRateScaled: fx?.rate ?? null, fxRateDate: fx?.date ?? null, ruleNote: `${note}${fxNote}`, documentNo,
  });
  const entry = (entryType: EntryDraft["entryType"], ruleId: string, partnerNo: string | null, description: string, lines: LineDraft[]): EntryDraft => ({
    entryType, documentNo: t.transactionId, partnerNo, postingDate: t.bookingDate, documentDate: t.bookingDate,
    description, ruleId, sourceRowId: ref.sourceRowId, reversesEntryId: null, lines,
  });
  const checkChart = (lines: LineDraft[]): PaymentNote | null => {
    const missing = [...new Set(lines.map((l) => l.account))].filter((a) => !ctx.chart.has(a));
    return missing.length ? { ruleId: "BOOKING_ACCOUNT_NOT_IN_CHART", severity: "error", message: `account(s) ${missing.join(", ")} not in the loaded chart` } : null;
  };

  // A decision assigning an unreferenced payment to an invoice counts as its reference.
  const assignment = ctx.assignments?.get(t.transactionId);
  const refs = extractInvoiceReferences(t.reference);
  const assigned = refs.length === 0 && assignment !== undefined;
  if (assigned) refs.push({ raw: `decision #${assignment.decisionId}`, invoiceNo: assignment.invoiceNo });
  const incoming = t.amountCents > 0n;

  if (refs.length > 0) {
    // O-8: match by invoice number only.
    const invoices = refs.map((r) => ctx.invoices.get(r.invoiceNo));
    const unknown = refs.filter((_, i) => !invoices[i]).map((r) => r.invoiceNo);
    if (unknown.length) return fail("PAYMENT_UNKNOWN_INVOICE", `reference "${t.reference}" names ${unknown.join(", ")}, which is not a booked invoice; not booked`);
    const invs = invoices as BookedInvoice[];
    const side = incoming ? "receivable" : "payable";
    if (invs.some((i) => i.side !== side)) {
      return fail("PAYMENT_DIRECTION_MISMATCH", `${incoming ? "incoming" : "outgoing"} payment references ${invs.map((i) => i.documentNo).join(", ")}, which ${incoming ? "is not a customer invoice" : "is not a supplier invoice"}; not booked`);
    }
    if (invs.some((i) => i.currency !== t.currency)) {
      return fail("PAYMENT_CURRENCY_MISMATCH", `payment in ${t.currency} references an invoice in ${invs.map((i) => i.currency).join("/")}; not booked`);
    }
    const partners = [...new Set(invs.map((i) => i.partnerNo))];
    if (partners.length > 1) return fail("PAYMENT_MULTI_PARTNER", `one payment references invoices of ${partners.join(", ")}; not booked`);

    const paid = abs(t.amountCents);
    let allocations: { inv: BookedInvoice; cents: bigint }[];
    if (invs.length === 1) {
      allocations = [{ inv: invs[0], cents: paid }]; // full amount; any difference stays open (O-8)
    } else {
      const sum = invs.reduce((a, i) => a + i.grossOriginalCents, 0n);
      if (sum !== paid) {
        return fail("PAYMENT_MULTI_UNALLOCATED", `payment of ${eur(paid)} ${t.currency} references ${invs.map((i) => i.documentNo).join(" + ")} totalling ${eur(sum)}; no allocation is invented (O-8); not booked`);
      }
      allocations = invs.map((i) => ({ inv: i, cents: i.grossOriginalCents }));
    }

    const sign = incoming ? -1n : 1n; // receivable credited for money in; payable debited for money out
    const partnerAccount = incoming ? ACCOUNTS.receivables : ACCOUNTS.payables;
    const partnerLines = allocations.map(({ inv, cents }) =>
      line(partnerAccount, sign * toEur(cents), sign * cents,
        `O-8 payment of ${inv.documentNo}${assigned ? ` (assigned by decision #${assignment!.decisionId})` : ""}`, inv.partnerNo, inv.documentNo),
    );
    const bankEur = -partnerLines.reduce((a, l) => a + l.amountCents, 0n);
    const lines = [line(BANK_ACCOUNT, bankEur, t.amountCents, `R-0 bank ${t.transactionId}`), ...partnerLines];
    const chartProblem = checkChart(lines);
    if (chartProblem) return { ok: false, ...chartProblem };

    const notes: PaymentNote[] = [];
    const ibanOwner = t.counterpartyIban ? ctx.partnerByIban.get(t.counterpartyIban) : undefined;
    if (ibanOwner && ibanOwner !== partners[0]) {
      notes.push({
        ruleId: "PAYMENT_IBAN_OTHER_PARTNER", severity: "warning",
        message: `paid from the IBAN of ${ibanOwner} for ${partners[0]}'s invoice(s); booked by invoice number (O-10)`,
      });
    }
    const draft = entry("payment", "O-8", partners[0], `Payment ${t.transactionId} ${t.counterpartyName}: ${t.reference}`, lines);
    if (assigned) draft.decisionId = assignment!.decisionId;
    return { ok: true, kind: "payment", notes, draft };
  }

  // O-9: bank fees.
  if (t.reference.trim() === "Kontoführung" && t.amountCents < 0n) {
    const lines = [
      line(BANK_FEE_ACCOUNT, toEur(-t.amountCents), -t.amountCents, "O-9 bank fee (no VAT)"),
      line(BANK_ACCOUNT, toEur(t.amountCents), t.amountCents, `R-0 bank ${t.transactionId}`),
    ];
    const chartProblem = checkChart(lines);
    if (chartProblem) return { ok: false, ...chartProblem };
    return { ok: true, kind: "bank_fee", notes: [], draft: entry("bank_fee", "O-9", null, `Bank fee ${t.transactionId} ${t.counterpartyName}`, lines) };
  }

  // O-6: refunds to a customer identified by exact name; always flagged for confirmation.
  if (t.reference.startsWith("Rückerstattung") && t.amountCents < 0n) {
    const matches = ctx.customersByName.get(t.counterpartyName) ?? [];
    if (matches.length !== 1) {
      return fail("PAYMENT_REFUND_PAYEE_UNKNOWN", `refund to "${t.counterpartyName}" matches ${matches.length} customers by exact name; not booked (O-6)`);
    }
    const lines = [
      line(ACCOUNTS.receivables, toEur(-t.amountCents), -t.amountCents, `O-6 refund to ${matches[0]} (matched by exact name)`, matches[0]),
      line(BANK_ACCOUNT, toEur(t.amountCents), t.amountCents, `R-0 bank ${t.transactionId}`),
    ];
    const chartProblem = checkChart(lines);
    if (chartProblem) return { ok: false, ...chartProblem };
    return {
      ok: true, kind: "refund",
      notes: [{ ruleId: "PAYMENT_REFUND_TO_CONFIRM", severity: "warning", message: `refund of ${eur(-t.amountCents)} ${t.currency} booked to ${matches[0]} by exact name; no credit note matches its amount; please confirm (O-6)` }],
      draft: entry("refund", "O-6", matches[0], `Refund ${t.transactionId} to ${t.counterpartyName}: ${t.reference}`, lines),
    };
  }

  // O-9: unidentified. The approved treatment needs a clearing account the chart does not have yet.
  return fail("PAYMENT_UNIDENTIFIED",
    `${incoming ? "incoming" : "outgoing"} ${eur(abs(t.amountCents))} ${t.currency} from "${t.counterpartyName}" (reference "${t.reference}") matches no invoice or partner; ` +
      "not booked until a clearing account is set up or the payer is identified (O-9)");
}

export interface PaymentLine {
  documentNo: string;
  /** EUR cents paid towards the invoice (positive = settles it). */
  paidEurCents: bigint;
  /** Paid in the invoice's own currency (positive = settles it). */
  paidOriginalCents: bigint;
  sourceRowId: bigint;
}

export interface SettlementFinding {
  ruleId: "PAYMENT_PARTIAL" | "PAYMENT_OVERPAID" | "PAYMENT_FX_DIFFERENCE";
  invoice: BookedInvoice;
  message: string;
  details: Record<string, string>;
  paymentRowIds: bigint[];
}

/** O-8 / O-5: what is still open per invoice after all payments. Unpaid invoices are normal open items. */
export function analyseSettlements(invoices: Map<string, BookedInvoice>, payments: readonly PaymentLine[]): SettlementFinding[] {
  const byDoc = new Map<string, PaymentLine[]>();
  for (const p of payments) byDoc.set(p.documentNo, [...(byDoc.get(p.documentNo) ?? []), p]);
  const out: SettlementFinding[] = [];
  for (const [doc, ps] of [...byDoc].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const inv = invoices.get(doc);
    if (!inv) continue;
    const paid = ps.reduce((a, p) => a + p.paidOriginalCents, 0n);
    const paidEur = ps.reduce((a, p) => a + p.paidEurCents, 0n);
    const gross = inv.grossOriginalCents;
    const base = { invoice: inv, paymentRowIds: ps.map((p) => p.sourceRowId) };
    const details = { paidCents: paid.toString(), grossCents: gross.toString(), currency: inv.currency };
    if (paid < gross) {
      out.push({ ...base, ruleId: "PAYMENT_PARTIAL", details,
        message: `${doc}: paid ${eur(paid)} of ${eur(gross)} ${inv.currency}; ${eur(gross - paid)} remains open (O-8).` });
    } else if (paid > gross) {
      out.push({ ...base, ruleId: "PAYMENT_OVERPAID", details,
        message: `${doc}: paid ${eur(paid)} for ${eur(gross)} ${inv.currency}; the excess of ${eur(paid - gross)} is a credit on ${inv.partnerNo}'s account (O-8).` });
    } else if (inv.currency !== "EUR" && paidEur !== inv.grossEurCents) {
      const diff = paidEur - inv.grossEurCents;
      // More EUR received from a customer is a gain; more EUR paid to a supplier is a loss.
      const gain = inv.side === "receivable" ? diff > 0n : diff < 0n;
      out.push({ ...base, ruleId: "PAYMENT_FX_DIFFERENCE", details: { ...details, invoiceEurCents: inv.grossEurCents.toString(), paidEurCents: paidEur.toString() },
        message: `${doc}: paid in full in ${inv.currency}, but at the payment date's rate that is ${eur(paidEur)} EUR against ${eur(inv.grossEurCents)} EUR booked; ` +
          `the exchange ${gain ? "gain" : "loss"} of ${eur(abs(diff))} EUR stays open on ${inv.partnerNo}'s account (O-5; no exchange-rate account set up).` });
    }
  }
  return out;
}
