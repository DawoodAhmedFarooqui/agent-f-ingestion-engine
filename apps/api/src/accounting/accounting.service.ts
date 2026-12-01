import { Inject, Injectable } from "@nestjs/common";
import type { Prisma } from "../generated/prisma/client.js";
import { IssuesService } from "../issues/issues.service.js";
import { type ResolvedData, rowKey } from "../validation/types.js";
import { type BookedEntry, draftInvoiceEntry, draftReversal, type EntryDraft } from "./invoice-booking.js";
import { analyseSettlements, type BookedInvoice, type PaymentLine, planPayment } from "./payment-booking.js";
import { ACCOUNTS, exportDateFromFileName } from "./rules.js";

export interface BookingSummary {
  /** New invoices and credit notes booked in this run. */
  booked: number;
  /** Delta corrections: original reversed and corrected version booked (O-7). */
  corrected: number;
  /** Already booked from the same source row: nothing to do. */
  unchanged: number;
  /** Invoices that could not be booked (each is an error issue). */
  notBooked: number;
  /** Invoice, credit-note and reversal entries in the journal after this run (payments are counted separately). */
  entriesTotal: number;
}

export interface PaymentSummary {
  /** Bank transactions booked in this run, by kind. */
  payments: number;
  bankFees: number;
  refunds: number;
  /** Already booked in an earlier run. */
  unchanged: number;
  /** Not booked (unidentified, unknown invoice, ...): each is an error issue. */
  notBooked: number;
  /** Reversed in this run because the decision that caused them was withdrawn (D-035). */
  reversed: number;
  /** Invoices with an open difference after all payments. */
  partial: number;
  overpaid: number;
  fxDifferences: number;
}

type Tx = Prisma.TransactionClient;
const CHUNK = 1000;

@Injectable()
export class AccountingService {
  constructor(@Inject(IssuesService) private readonly issues: IssuesService) {}

  /**
   * Makes the journal follow the resolved invoices (idempotent):
   * - not booked yet               -> book it
   * - booked from the same row      -> nothing to do
   * - booked from a different row   -> reverse the old entry, book the corrected one (O-7)
   * - booked but no longer resolved -> error issue; no approved rule for reversing it automatically
   * An invoice that cannot be booked is left as it is and reported as an error issue.
   */
  async bookInvoices(tx: Tx, runId: bigint, resolved: ResolvedData): Promise<BookingSummary> {
    const ctx = { fxRates: resolved.fxRates, chart: new Set(resolved.accounts.keys()) };
    const active = await tx.journalEntry.findMany({
      where: { entryType: { in: ["invoice", "credit_note"] }, reversedBy: null },
      include: { lines: { orderBy: { lineNo: "asc" } }, decision: { select: { withdrawnAt: true } } },
    });
    const activeByDoc = new Map(active.map((e) => [e.documentNo, e]));

    const drafts: EntryDraft[] = [];
    const summary = { booked: 0, corrected: 0, unchanged: 0, notBooked: 0 };
    const invoiceNos = [...resolved.invoices.keys()].sort();

    for (const no of invoiceNos) {
      const inv = resolved.invoices.get(no)!;
      const existing = activeByDoc.get(no);
      if (existing && existing.sourceRowId === inv.ref.sourceRowId) {
        summary.unchanged++;
        continue;
      }
      const partner = resolved.partners.get(inv.value.partnerNo)!.value; // validation excludes unknown partners

      let postingDate = inv.value.invoiceDate;
      if (existing) {
        const exportDate = exportDateFromFileName(inv.ref.fileName);
        if (!exportDate) {
          await this.problem(tx, runId, no, inv.ref.sourceRowId, rowKey(inv.ref), "BOOKING_CORRECTION_DATE_UNKNOWN",
            `${no} was corrected in ${inv.ref.fileName}, but the file name has no export date to post the correction on (O-7). The original booking stays.`);
          summary.notBooked++;
          continue;
        }
        postingDate = exportDate;
      }

      const result = draftInvoiceEntry(inv, partner, ctx, postingDate);
      if (!result.ok) {
        await this.problem(tx, runId, no, inv.ref.sourceRowId, rowKey(inv.ref), result.ruleId,
          `${no} was not booked: ${result.message}.${existing ? " The original booking stays." : ""}`);
        summary.notBooked++;
        continue;
      }
      const decisionId = resolved.decidedVersions.get(no);
      if (decisionId !== undefined) result.value.decisionId = decisionId;
      if (existing) {
        drafts.push(draftReversal(existing as BookedEntry, postingDate, inv.ref.sourceRowId,
          `corrected version in ${inv.ref.fileName} row ${inv.ref.rowNumber}`));
        summary.corrected++;
      } else {
        summary.booked++;
      }
      drafts.push(result.value);
    }

    for (const e of active) {
      if (resolved.invoices.has(e.documentNo)) continue;
      if (e.decisionId !== null && e.decision?.withdrawnAt) {
        // S8 / D-035: booked only because of a decision that is now withdrawn: cancel it on its own posting date.
        drafts.push(draftReversal(e as BookedEntry, e.postingDate, e.sourceRowId, `decision #${e.decisionId} withdrawn`, e.decisionId));
        summary.corrected++;
        continue;
      }
      await this.problem(tx, runId, e.documentNo, e.sourceRowId, `entry-${e.id}`, "BOOKING_ENTRY_NO_LONGER_VALID",
        `${e.documentNo} is booked (entry #${e.id}) but is no longer a valid invoice after validation. ` +
          `No approved rule reverses it automatically; the finance lead must decide.`);
    }

    await this.persist(tx, runId, drafts);
    return { ...summary, entriesTotal: await tx.journalEntry.count({ where: { entryType: { in: ["invoice", "credit_note", "reversal"] } } }) };
  }

  async persist(tx: Tx, runId: bigint, drafts: EntryDraft[]): Promise<void> {
    const keyOf = (d: { entryType: string; documentNo: string; sourceRowId: bigint }) => `${d.entryType}|${d.documentNo}|${d.sourceRowId}`;
    const ids = new Map<string, bigint>();
    for (let i = 0; i < drafts.length; i += CHUNK) {
      const created = await tx.journalEntry.createManyAndReturn({
        data: drafts.slice(i, i + CHUNK).map((d) => ({
          entryType: d.entryType, documentNo: d.documentNo, partnerNo: d.partnerNo, postingDate: d.postingDate,
          documentDate: d.documentDate, description: d.description, ruleId: d.ruleId, sourceRowId: d.sourceRowId,
          bookedInRunId: runId, reversesEntryId: d.reversesEntryId, decisionId: d.decisionId ?? null,
        })),
        select: { id: true, entryType: true, documentNo: true, sourceRowId: true },
      });
      for (const c of created) ids.set(keyOf(c), c.id);
    }
    const lines = drafts.flatMap((d) =>
      d.lines.map((l, i) => ({
        entryId: ids.get(keyOf(d))!, lineNo: i + 1, account: l.account,
        debitCents: l.amountCents > 0n ? l.amountCents : 0n, creditCents: l.amountCents < 0n ? -l.amountCents : 0n,
        partnerNo: l.partnerNo, currency: l.currency, originalCents: l.originalCents, fxRateScaled: l.fxRateScaled,
        fxRateDate: l.fxRateDate, ruleNote: l.ruleNote, documentNo: l.documentNo,
      })),
    );
    for (let i = 0; i < lines.length; i += CHUNK) await tx.journalLine.createMany({ data: lines.slice(i, i + CHUNK) });
  }

  /**
   * Books bank transactions (O-5, O-6, O-8, O-9, O-10), idempotently: one entry per bank row. Then
   * compares, per invoice, what was paid with what was invoiced and reports the differences, which
   * stay open on the partner account (no tolerance, no automatic write-off).
   */
  async bookPayments(tx: Tx, runId: bigint, resolved: ResolvedData): Promise<PaymentSummary> {
    const invoices = await this.bookedInvoices(tx);
    const customersByName = new Map<string, string[]>();
    const partnerByIban = new Map<string, string>();
    for (const [no, { value: p }] of resolved.partners) {
      if (p.type === "customer") customersByName.set(p.name, [...(customersByName.get(p.name) ?? []), no]);
      if (p.iban && !partnerByIban.has(p.iban)) partnerByIban.set(p.iban, no); // first by partner number
    }
    const ctx = {
      invoices, customersByName, partnerByIban, fxRates: resolved.fxRates, chart: new Set(resolved.accounts.keys()),
      assignments: resolved.decisions.paymentAssignments,
    };

    // Active bank-row entries. One booked because of a decision that is now withdrawn is reversed on its
    // own posting date (D-035), and its transaction is treated as not booked again.
    const bookedEntries = await tx.journalEntry.findMany({
      where: { entryType: { in: ["payment", "bank_fee", "refund"] }, reversedBy: null },
      include: { lines: { orderBy: { lineNo: "asc" } }, decision: { select: { withdrawnAt: true } } },
    });
    const drafts = [];
    let reversedCount = 0;
    const alreadyBooked = new Set<bigint>();
    for (const e of bookedEntries) {
      if (e.decisionId !== null && e.decision?.withdrawnAt) {
        drafts.push(draftReversal(e as BookedEntry, e.postingDate, e.sourceRowId, `decision #${e.decisionId} withdrawn`, e.decisionId));
        reversedCount++;
      } else {
        alreadyBooked.add(e.sourceRowId);
      }
    }
    const summary: PaymentSummary = {
      payments: 0, bankFees: 0, refunds: 0, unchanged: 0, notBooked: 0, reversed: reversedCount, partial: 0, overpaid: 0, fxDifferences: 0,
    };
    const txs = [...resolved.bankTransactions.values()].sort((a, b) => (a.value.transactionId < b.value.transactionId ? -1 : 1));
    for (const t of txs) {
      const plan = planPayment(t, ctx);
      const record = (ruleId: string, severity: "error" | "warning", message: string) =>
        this.issues.record(tx, {
          runId, fingerprint: `${ruleId}:bank_transaction:${t.value.transactionId}:${rowKey(t.ref)}`, ruleId, severity,
          entityType: "bank_transaction", entityKey: t.value.transactionId, message: `${t.value.transactionId}: ${message}`,
          details: { reference: t.value.reference, amountCents: t.value.amountCents.toString(), currency: t.value.currency },
          sourceRowIds: [t.ref.sourceRowId],
        });
      if (alreadyBooked.has(t.ref.sourceRowId)) {
        // Booked in an earlier run: book nothing, but re-record its warnings so they stay current.
        if (plan.ok) for (const n of plan.notes) await record(n.ruleId, n.severity, n.message);
        summary.unchanged++;
        continue;
      }
      if (!plan.ok) {
        await record(plan.ruleId, plan.severity, plan.message);
        summary.notBooked++;
        continue;
      }
      for (const n of plan.notes) await record(n.ruleId, n.severity, n.message);
      drafts.push(plan.draft);
      if (plan.kind === "payment") summary.payments++;
      else if (plan.kind === "bank_fee") summary.bankFees++;
      else summary.refunds++;
    }
    await this.persist(tx, runId, drafts);

    // Differences per invoice, over all payments booked so far (recomputed every run, so a later
    // correction can turn an exact payment into an overpayment).
    const paymentLines = await tx.journalLine.findMany({
      where: { documentNo: { not: null }, account: { in: [ACCOUNTS.receivables, ACCOUNTS.payables] }, entry: { entryType: "payment", reversedBy: null } },
      include: { entry: { select: { sourceRowId: true } } },
    });
    const payments: PaymentLine[] = paymentLines.map((l) => {
      const settles = l.account === ACCOUNTS.receivables ? l.creditCents - l.debitCents : l.debitCents - l.creditCents;
      const original = l.originalCents === null ? settles : l.account === ACCOUNTS.receivables ? -l.originalCents : l.originalCents;
      return { documentNo: l.documentNo!, paidEurCents: settles, paidOriginalCents: original, sourceRowId: l.entry.sourceRowId };
    });
    for (const f of analyseSettlements(invoices, payments)) {
      if (f.ruleId === "PAYMENT_PARTIAL") summary.partial++;
      else if (f.ruleId === "PAYMENT_OVERPAID") summary.overpaid++;
      else summary.fxDifferences++;
      await this.issues.record(tx, {
        runId, fingerprint: `${f.ruleId}:invoice:${f.invoice.documentNo}:${f.details.grossCents}:${f.details.paidCents}`,
        ruleId: f.ruleId, severity: "warning", entityType: "invoice", entityKey: f.invoice.documentNo, message: f.message,
        details: f.details, sourceRowIds: [f.invoice.sourceRowId, ...f.paymentRowIds],
      });
    }
    return summary;
  }

  /** Active (not reversed) invoice and credit-note entries, with their receivable/payable line. */
  private async bookedInvoices(tx: Tx): Promise<Map<string, BookedInvoice>> {
    const entries = await tx.journalEntry.findMany({
      where: { entryType: { in: ["invoice", "credit_note"] }, reversedBy: null },
      include: { lines: { where: { account: { in: [ACCOUNTS.receivables, ACCOUNTS.payables] } } } },
    });
    const out = new Map<string, BookedInvoice>();
    for (const e of entries) {
      const l = e.lines[0];
      if (!l || !e.partnerNo) continue;
      const receivable = l.account === ACCOUNTS.receivables;
      const eurCents = receivable ? l.debitCents - l.creditCents : l.creditCents - l.debitCents;
      const original = l.originalCents === null ? eurCents : receivable ? l.originalCents : -l.originalCents;
      out.set(e.documentNo, {
        documentNo: e.documentNo, partnerNo: e.partnerNo, side: receivable ? "receivable" : "payable", currency: l.currency,
        grossOriginalCents: original, grossEurCents: eurCents, sourceRowId: e.sourceRowId,
      });
    }
    return out;
  }

  private async problem(tx: Tx, runId: bigint, documentNo: string, sourceRowId: bigint, key: string, ruleId: string, message: string) {
    await this.issues.record(tx, {
      runId, fingerprint: `${ruleId}:invoice:${documentNo}:${key}`, ruleId, severity: "error", entityType: "invoice",
      entityKey: documentNo, message, details: {}, sourceRowIds: [sourceRowId],
    });
  }
}
