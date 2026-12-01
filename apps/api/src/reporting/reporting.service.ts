/**
 * Read-only reports over the journal. Every figure is computed by SQL from the database, so it can be
 * reproduced, and every report carries self-checks that must hold for the numbers to be trusted.
 */
import { Inject, Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service.js";

export interface TrialBalanceRow { account: string; name: string | null; debitCents: bigint; creditCents: bigint; balanceCents: bigint }

export type OpenItemStatus = "open" | "part_paid" | "paid" | "overpaid" | "paid_fx_difference" | "credit_note";

export interface OpenItem {
  documentNo: string;
  entryType: "invoice" | "credit_note";
  partnerNo: string;
  side: "receivable" | "payable";
  currency: string;
  documentDate: Date;
  dueDate: Date | null;
  grossEurCents: bigint;
  paidEurCents: bigint;
  openEurCents: bigint;
  grossOriginalCents: bigint;
  paidOriginalCents: bigint;
  status: OpenItemStatus;
  /** Days past the due date at the report date (open or part-paid items only). */
  daysOverdue: number | null;
}

export interface PartnerBalance { partnerNo: string; name: string | null; side: "receivable" | "payable"; balanceCents: bigint }

export interface UnbookedTransaction {
  transactionId: string; bookingDate: Date; amountCents: bigint; currency: string; counterpartyName: string; reference: string; ruleId: string | null;
}

export interface BankReconciliation {
  periodFrom: Date | null;
  periodTo: Date | null;
  statementCount: number;
  bookedCount: number;
  /** Per currency: sum of all statement lines, and of those booked (original currency). */
  byCurrency: { currency: string; statementCents: bigint; bookedCents: bigint; unbookedCents: bigint; count: number }[];
  /** Balance of account 1800 in EUR (USD lines at estimated rates). */
  ledgerBankCents: bigint;
  unbooked: UnbookedTransaction[];
}

export interface IssueSummary { severity: string; ruleId: string; count: number; decided: number }

export interface Check { name: string; ok: boolean; detail: string }

export interface Report {
  generatedFrom: { latestRunId: number | null; latestRunFinishedAt: Date | null; files: { fileName: string; sha256: string; rows: number; firstRunId: number }[] };
  asOf: Date | null;
  trialBalance: TrialBalanceRow[];
  openItems: OpenItem[];
  partnerBalances: PartnerBalance[];
  bank: BankReconciliation;
  currentIssues: IssueSummary[];
  staleIssues: number;
  journal: { entries: number; byType: Record<string, number> };
  checks: Check[];
}

const RECEIVABLES = "1200";
const PAYABLES = "3300";
const BANK = "1800";
const DAY_MS = 86_400_000;

@Injectable()
export class ReportingService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async build(): Promise<Report> {
    const db = this.prisma;
    const latestRun = await db.importRun.findFirst({ where: { status: "succeeded" }, orderBy: { id: "desc" } });
    const files = await db.$queryRaw<{ fileName: string; sha256: string; rows: bigint; firstRunId: bigint }[]>`
      SELECT f.file_name AS "fileName", f.sha256, count(r.id) AS rows, f.first_import_run_id AS "firstRunId"
      FROM source_file f LEFT JOIN source_row r ON r.source_file_id = f.id GROUP BY f.id ORDER BY f.id`;

    const trialBalance = await db.$queryRaw<TrialBalanceRow[]>`
      SELECT l.account, a.name, sum(l.debit_cents)::bigint AS "debitCents", sum(l.credit_cents)::bigint AS "creditCents",
             sum(l.debit_cents - l.credit_cents)::bigint AS "balanceCents"
      FROM journal_line l
      LEFT JOIN (SELECT DISTINCT ON (account) account, name FROM stg_account ORDER BY account, id DESC) a USING (account)
      GROUP BY l.account, a.name ORDER BY l.account`;

    const bank = await this.bankReconciliation();
    const asOf = bank.periodTo;
    const openItems = await this.openItems(asOf);
    const partnerBalances = await db.$queryRaw<PartnerBalance[]>`
      SELECT l.partner_no AS "partnerNo", p.name, CASE WHEN l.account = ${RECEIVABLES} THEN 'receivable' ELSE 'payable' END AS side,
             CASE WHEN l.account = ${RECEIVABLES} THEN sum(l.debit_cents - l.credit_cents) ELSE sum(l.credit_cents - l.debit_cents) END::bigint AS "balanceCents"
      FROM journal_line l
      LEFT JOIN (SELECT DISTINCT ON (partner_no) partner_no, name FROM stg_partner ORDER BY partner_no, id DESC) p ON p.partner_no = l.partner_no
      WHERE l.account IN (${RECEIVABLES}, ${PAYABLES})
      GROUP BY l.partner_no, p.name, l.account ORDER BY l.account, l.partner_no`;

    const latestId = latestRun?.id ?? -1n;
    const currentIssues = (await db.$queryRaw<{ severity: string; ruleId: string; count: bigint; decided: bigint }[]>`
      SELECT i.severity, i.rule_id AS "ruleId", count(*) AS count,
             count(*) FILTER (WHERE EXISTS (SELECT 1 FROM decision d WHERE d.issue_id = i.id AND d.withdrawn_at IS NULL)) AS decided
      FROM issue i WHERE i.last_seen_run_id = ${latestId}
      GROUP BY i.severity, i.rule_id ORDER BY i.severity, i.rule_id`)
      .map((r) => ({ severity: r.severity, ruleId: r.ruleId, count: Number(r.count), decided: Number(r.decided) }));
    const staleIssues = await db.issue.count({ where: { lastSeenRunId: { lt: latestId } } });
    const byType = Object.fromEntries(
      (await db.journalEntry.groupBy({ by: ["entryType"], _count: true, orderBy: { entryType: "asc" } })).map((r) => [r.entryType, r._count]),
    );

    const report: Report = {
      generatedFrom: {
        latestRunId: latestRun ? Number(latestRun.id) : null,
        latestRunFinishedAt: latestRun?.finishedAt ?? null,
        files: files.map((f) => ({ fileName: f.fileName, sha256: f.sha256, rows: Number(f.rows), firstRunId: Number(f.firstRunId) })),
      },
      asOf,
      trialBalance,
      openItems,
      partnerBalances,
      bank,
      currentIssues,
      staleIssues,
      journal: { entries: Object.values(byType).reduce((a, b) => a + b, 0), byType },
      checks: [],
    };
    report.checks = await this.checks(report);
    return report;
  }

  /** Per invoice / credit note (active entries only): gross, paid and open, in EUR and original currency. */
  private async openItems(asOf: Date | null): Promise<OpenItem[]> {
    const rows = await this.prisma.$queryRaw<Omit<OpenItem, "status" | "daysOverdue" | "openEurCents">[]>`
      WITH inv AS (
        SELECT e.document_no, e.entry_type, e.partner_no, e.document_date, i.due_date, l.account, l.currency,
               CASE WHEN l.account = ${RECEIVABLES} THEN l.debit_cents - l.credit_cents ELSE l.credit_cents - l.debit_cents END AS gross_eur,
               CASE WHEN l.original_cents IS NULL
                    THEN CASE WHEN l.account = ${RECEIVABLES} THEN l.debit_cents - l.credit_cents ELSE l.credit_cents - l.debit_cents END
                    ELSE CASE WHEN l.account = ${RECEIVABLES} THEN l.original_cents ELSE -l.original_cents END END AS gross_orig
        FROM journal_entry e
        JOIN journal_line l ON l.entry_id = e.id AND l.account IN (${RECEIVABLES}, ${PAYABLES})
        LEFT JOIN stg_invoice i ON i.source_row_id = e.source_row_id
        WHERE e.entry_type IN ('invoice', 'credit_note')
          AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.reverses_entry_id = e.id)
      ),
      pay AS (
        SELECT l.document_no,
               sum(CASE WHEN l.account = ${RECEIVABLES} THEN l.credit_cents - l.debit_cents ELSE l.debit_cents - l.credit_cents END) AS paid_eur,
               sum(CASE WHEN l.original_cents IS NULL
                        THEN CASE WHEN l.account = ${RECEIVABLES} THEN l.credit_cents - l.debit_cents ELSE l.debit_cents - l.credit_cents END
                        ELSE CASE WHEN l.account = ${RECEIVABLES} THEN -l.original_cents ELSE l.original_cents END END) AS paid_orig
        FROM journal_line l JOIN journal_entry e ON e.id = l.entry_id
        WHERE e.entry_type = 'payment' AND l.document_no IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.reverses_entry_id = e.id)
        GROUP BY l.document_no
      )
      SELECT inv.document_no AS "documentNo", inv.entry_type AS "entryType", inv.partner_no AS "partnerNo",
             CASE WHEN inv.account = ${RECEIVABLES} THEN 'receivable' ELSE 'payable' END AS side,
             inv.currency, inv.document_date AS "documentDate", inv.due_date AS "dueDate",
             inv.gross_eur::bigint AS "grossEurCents", coalesce(pay.paid_eur, 0)::bigint AS "paidEurCents",
             inv.gross_orig::bigint AS "grossOriginalCents", coalesce(pay.paid_orig, 0)::bigint AS "paidOriginalCents"
      FROM inv LEFT JOIN pay ON pay.document_no = inv.document_no
      ORDER BY inv.document_no`;
    return rows.map((r) => {
      const openEurCents = r.grossEurCents - r.paidEurCents;
      let status: OpenItemStatus;
      if (r.entryType === "credit_note") status = "credit_note";
      else if (r.paidOriginalCents === 0n) status = "open";
      else if (r.paidOriginalCents < r.grossOriginalCents) status = "part_paid";
      else if (r.paidOriginalCents > r.grossOriginalCents) status = "overpaid";
      else status = openEurCents === 0n ? "paid" : "paid_fx_difference";
      const overdue = (status === "open" || status === "part_paid") && asOf && r.dueDate && asOf > r.dueDate;
      return { ...r, openEurCents, status, daysOverdue: overdue ? Math.round((asOf.getTime() - r.dueDate!.getTime()) / DAY_MS) : null };
    });
  }

  private async bankReconciliation(): Promise<BankReconciliation> {
    const db = this.prisma;
    const [period] = await db.$queryRaw<{ from: Date | null; to: Date | null }[]>`
      SELECT min(booking_date) AS "from", max(booking_date) AS "to" FROM stg_bank_transaction`;
    const byCurrency = await db.$queryRaw<{ currency: string; statementCents: bigint; bookedCents: bigint; unbookedCents: bigint; count: bigint }[]>`
      SELECT t.currency, sum(t.amount_cents)::bigint AS "statementCents",
             coalesce(sum(t.amount_cents) FILTER (WHERE b.source_row_id IS NOT NULL), 0)::bigint AS "bookedCents",
             coalesce(sum(t.amount_cents) FILTER (WHERE b.source_row_id IS NULL), 0)::bigint AS "unbookedCents",
             count(*) AS count
      FROM stg_bank_transaction t
      LEFT JOIN (SELECT DISTINCT e.source_row_id FROM journal_entry e WHERE e.entry_type IN ('payment','bank_fee','refund')
                   AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.reverses_entry_id = e.id)) b
        ON b.source_row_id = t.source_row_id
      GROUP BY t.currency ORDER BY t.currency`;
    const unbooked = await db.$queryRaw<UnbookedTransaction[]>`
      SELECT t.transaction_id AS "transactionId", t.booking_date AS "bookingDate", t.amount_cents AS "amountCents", t.currency,
             t.counterparty_name AS "counterpartyName", t.reference,
             (SELECT i.rule_id FROM issue i WHERE i.entity_type = 'bank_transaction' AND i.entity_key = t.transaction_id
                AND i.severity = 'error' ORDER BY i.id DESC LIMIT 1) AS "ruleId"
      FROM stg_bank_transaction t
      WHERE NOT EXISTS (SELECT 1 FROM journal_entry e WHERE e.source_row_id = t.source_row_id
                          AND e.entry_type IN ('payment','bank_fee','refund')
                          AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.reverses_entry_id = e.id))
      ORDER BY t.booking_date, t.transaction_id`;
    const [ledger] = await db.$queryRaw<{ cents: bigint | null }[]>`
      SELECT sum(debit_cents - credit_cents)::bigint AS cents FROM journal_line WHERE account = ${BANK}`;
    const statementCount = byCurrency.reduce((a, c) => a + Number(c.count), 0);
    return {
      periodFrom: period?.from ?? null,
      periodTo: period?.to ?? null,
      statementCount,
      bookedCount: statementCount - unbooked.length,
      byCurrency: byCurrency.map((c) => ({ ...c, count: Number(c.count) })),
      ledgerBankCents: ledger?.cents ?? 0n,
      unbooked,
    };
  }

  /** Self-checks: if any fails, the report says so at the top. */
  private async checks(r: Report): Promise<Check[]> {
    const eur = (c: bigint) => (Number(c) / 100).toFixed(2);
    const debit = r.trialBalance.reduce((a, t) => a + t.debitCents, 0n);
    const credit = r.trialBalance.reduce((a, t) => a + t.creditCents, 0n);
    const account = (no: string) => r.trialBalance.find((t) => t.account === no)?.balanceCents ?? 0n;
    const partnerSum = (side: string) => r.partnerBalances.filter((p) => p.side === side).reduce((a, p) => a + p.balanceCents, 0n);
    const openSum = (side: string) => r.openItems.filter((o) => o.side === side).reduce((a, o) => a + o.openEurCents, 0n);
    const [refunds] = await this.prisma.$queryRaw<{ cents: bigint | null }[]>`
      SELECT sum(l.debit_cents - l.credit_cents)::bigint AS cents FROM journal_line l JOIN journal_entry e ON e.id = l.entry_id
      WHERE e.entry_type = 'refund' AND l.account = ${RECEIVABLES}`;
    const [unbalanced] = await this.prisma.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM (SELECT entry_id FROM journal_line GROUP BY entry_id HAVING sum(debit_cents) <> sum(credit_cents)) x`;
    const eurRow = r.bank.byCurrency.find((c) => c.currency === "EUR");
    const [eurBank] = await this.prisma.$queryRaw<{ cents: bigint | null }[]>`
      SELECT sum(debit_cents - credit_cents)::bigint AS cents FROM journal_line WHERE account = ${BANK} AND currency = 'EUR'`;
    const refundCents = refunds?.cents ?? 0n;

    return [
      { name: "Trial balance: total debits = total credits", ok: debit === credit, detail: `${eur(debit)} / ${eur(credit)}` },
      { name: "Every journal entry balances", ok: unbalanced.n === 0n, detail: `${unbalanced.n} unbalanced` },
      { name: "Customer balances add up to account 1200", ok: partnerSum("receivable") === account(RECEIVABLES), detail: `${eur(partnerSum("receivable"))} vs ${eur(account(RECEIVABLES))}` },
      { name: "Supplier balances add up to account 3300", ok: partnerSum("payable") === -account(PAYABLES), detail: `${eur(partnerSum("payable"))} vs ${eur(-account(PAYABLES))}` },
      {
        name: "Open items + refunds reconcile to account 1200", ok: openSum("receivable") + refundCents === account(RECEIVABLES),
        detail: `${eur(openSum("receivable"))} + ${eur(refundCents)} vs ${eur(account(RECEIVABLES))}`,
      },
      { name: "Open supplier items reconcile to account 3300", ok: openSum("payable") === -account(PAYABLES), detail: `${eur(openSum("payable"))} vs ${eur(-account(PAYABLES))}` },
      {
        name: "Bank 1800 (EUR lines) = booked EUR statement lines", ok: (eurBank?.cents ?? 0n) === (eurRow?.bookedCents ?? 0n),
        detail: `${eur(eurBank?.cents ?? 0n)} vs ${eur(eurRow?.bookedCents ?? 0n)}`,
      },
    ];
  }

  /** Everything known about one document (invoice/credit note) or bank transaction, for "where does this number come from?". */
  async trace(key: string) {
    const db = this.prisma;
    const stagedInvoices = await db.stgInvoice.findMany({
      where: { invoiceNo: key }, include: { sourceRow: { include: { sourceFile: true } } }, orderBy: { sourceRowId: "asc" },
    });
    const stagedTx = await db.stgBankTransaction.findMany({
      where: { transactionId: key }, include: { sourceRow: { include: { sourceFile: true } } },
    });
    const entries = await db.journalEntry.findMany({
      where: { OR: [{ documentNo: key }, { lines: { some: { documentNo: key } } }] },
      include: { lines: { orderBy: { lineNo: "asc" } }, sourceRow: { include: { sourceFile: true } }, reverses: { select: { id: true } }, reversedBy: { select: { id: true } } },
      orderBy: { id: "asc" },
    });
    const issues = await db.issue.findMany({
      where: { entityKey: { in: [key, ...entries.map((e) => e.documentNo)] } },
      orderBy: [{ lastSeenRunId: "desc" }, { id: "asc" }],
    });
    const latestRun = await db.importRun.findFirst({ where: { status: "succeeded" }, orderBy: { id: "desc" } });
    return { key, stagedInvoices, stagedTx, entries, issues, latestRunId: latestRun?.id ?? null };
  }
}

export type Trace = Awaited<ReturnType<ReportingService["trace"]>>;
