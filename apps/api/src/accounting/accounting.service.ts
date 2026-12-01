import { Inject, Injectable } from "@nestjs/common";
import type { Prisma } from "../generated/prisma/client.js";
import { IssuesService } from "../issues/issues.service.js";
import { type ResolvedData, rowKey } from "../validation/types.js";
import { type BookedEntry, draftInvoiceEntry, draftReversal, type EntryDraft } from "./invoice-booking.js";
import { exportDateFromFileName } from "./rules.js";

export interface BookingSummary {
  /** New invoices and credit notes booked in this run. */
  booked: number;
  /** Delta corrections: original reversed and corrected version booked (O-7). */
  corrected: number;
  /** Already booked from the same source row: nothing to do. */
  unchanged: number;
  /** Invoices that could not be booked (each is an error issue). */
  notBooked: number;
  /** All journal entries after this run. */
  entriesTotal: number;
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
      include: { lines: { orderBy: { lineNo: "asc" } } },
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
      await this.problem(tx, runId, e.documentNo, e.sourceRowId, `entry-${e.id}`, "BOOKING_ENTRY_NO_LONGER_VALID",
        `${e.documentNo} is booked (entry #${e.id}) but is no longer a valid invoice after validation. ` +
          `No approved rule reverses it automatically; the finance lead must decide.`);
    }

    await this.persist(tx, runId, drafts);
    return { ...summary, entriesTotal: await tx.journalEntry.count() };
  }

  private async persist(tx: Tx, runId: bigint, drafts: EntryDraft[]): Promise<void> {
    const keyOf = (d: { entryType: string; documentNo: string; sourceRowId: bigint }) => `${d.entryType}|${d.documentNo}|${d.sourceRowId}`;
    const ids = new Map<string, bigint>();
    for (let i = 0; i < drafts.length; i += CHUNK) {
      const created = await tx.journalEntry.createManyAndReturn({
        data: drafts.slice(i, i + CHUNK).map((d) => ({
          entryType: d.entryType, documentNo: d.documentNo, partnerNo: d.partnerNo, postingDate: d.postingDate,
          documentDate: d.documentDate, description: d.description, ruleId: d.ruleId, sourceRowId: d.sourceRowId,
          bookedInRunId: runId, reversesEntryId: d.reversesEntryId,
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
        fxRateDate: l.fxRateDate, ruleNote: l.ruleNote,
      })),
    );
    for (let i = 0; i < lines.length; i += CHUNK) await tx.journalLine.createMany({ data: lines.slice(i, i + CHUNK) });
  }

  private async problem(tx: Tx, runId: bigint, documentNo: string, sourceRowId: bigint, key: string, ruleId: string, message: string) {
    await this.issues.record(tx, {
      runId, fingerprint: `${ruleId}:invoice:${documentNo}:${key}`, ruleId, severity: "error", entityType: "invoice",
      entityKey: documentNo, message, details: {}, sourceRowIds: [sourceRowId],
    });
  }
}
