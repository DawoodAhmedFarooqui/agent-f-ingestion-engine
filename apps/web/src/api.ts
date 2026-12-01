/** Typed access to the review API. Money arrives as cent strings (BigInt-safe). */

export type Cents = string;

export interface Check { name: string; ok: boolean; detail: string }
export interface StatusSummary { status: string; label: string; count: number; openEurCents: Cents }
export interface SideSummary { side: "receivable" | "payable"; documents: number; openEurCents: Cents; overdue: number; statuses: StatusSummary[] }
export interface Unbooked { transactionId: string; bookingDate: string; amountCents: Cents; currency: string; counterpartyName: string; reference: string; ruleId: string | null }
export interface Summary {
  generatedFrom: { latestRunId: number | null; latestRunFinishedAt: string | null; files: { fileName: string; sha256: string; rows: number; firstRunId: number }[] };
  asOf: string | null;
  checks: Check[];
  trialBalance: { account: string; name: string | null; debitCents: Cents; creditCents: Cents; balanceCents: Cents }[];
  openItemSummary: SideSummary[];
  bank: { statementCount: number; bookedCount: number; ledgerBankCents: Cents; unbooked: Unbooked[]; periodFrom: string | null; periodTo: string | null };
  currentIssues: { severity: string; ruleId: string; count: number; decided: number }[];
  journal: { entries: number; byType: Record<string, number> };
}
export interface OpenItem {
  documentNo: string; entryType: string; partnerNo: string; side: string; currency: string; documentDate: string; dueDate: string | null;
  grossEurCents: Cents; paidEurCents: Cents; openEurCents: Cents; grossOriginalCents: Cents; paidOriginalCents: Cents; status: string; daysOverdue: number | null;
}
export interface Decision { id: string; decisionType: string; reason: string; decidedBy: string; decidedAt: string; payload: Record<string, string> }
export interface Issue { id: string; ruleId: string; severity: string; entityType: string; entityKey: string; message: string; decision: Decision | null }
export interface TraceLine { account: string; debitCents: Cents; creditCents: Cents; partnerNo: string | null; documentNo: string | null; ruleNote: string; currency: string }
export interface SourceRowRef { rowNumber: number; rawText: string; sourceFile: { fileName: string; sha256: string; firstImportRunId: string } }
export interface Trace {
  key: string;
  stagedInvoices: { sourceRowId: string; sourceRow: SourceRowRef }[];
  stagedTx: { sourceRow: SourceRowRef }[];
  entries: { id: string; entryType: string; documentNo: string; postingDate: string; documentDate: string; ruleId: string; bookedInRunId: string;
    sourceRowId: string; decisionId: string | null; sourceRow: SourceRowRef; reverses: { id: string } | null; reversedBy: { id: string } | null; lines: TraceLine[] }[];
  issues: { id: string; ruleId: string; severity: string; message: string; lastSeenRunId: string }[];
  latestRunId: string | null;
}
export interface RunResult { decision: Decision; run: { runId: number; booking?: { booked: number; corrected: number }; payments?: { payments: number; notBooked: number; reversed: number } } }

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { headers: { "Content-Type": "application/json" }, ...init });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof body.message === "string" ? body.message : `Request failed (${res.status})`);
  return body as T;
}

export const api = {
  summary: () => request<Summary>("/api/summary"),
  openItems: (q: { side?: string; status?: string; q?: string }) =>
    request<{ total: number; items: OpenItem[] }>(`/api/open-items?${new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][])}`),
  issues: (q: { rule?: string; severity?: string; undecided?: boolean }) =>
    request<Issue[]>(`/api/issues?${new URLSearchParams({ rule: q.rule ?? "", severity: q.severity ?? "", undecided: String(!!q.undecided) })}`),
  issueRows: (id: string) => request<{ row: string; rawText: string }[]>(`/api/issues/${id}/rows`),
  trace: (key: string) => request<Trace>(`/api/trace/${encodeURIComponent(key)}`),
  decide: (id: string, body: { type: string; invoiceNo?: string; row?: string; reason: string; decidedBy: string }) =>
    request<RunResult>(`/api/issues/${id}/decisions`, { method: "POST", body: JSON.stringify(body) }),
  withdraw: (decisionId: string, body: { reason: string; withdrawnBy: string }) =>
    request<RunResult>(`/api/decisions/${decisionId}/withdraw`, { method: "POST", body: JSON.stringify(body) }),
};

export function eur(cents: Cents | number | null | undefined): string {
  if (cents === null || cents === undefined) return "–";
  const big = BigInt(cents);
  const neg = big < 0n;
  const abs = neg ? -big : big;
  const whole = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${neg ? "−" : ""}${whole},${(abs % 100n).toString().padStart(2, "0")}`;
}
export const day = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString("de-DE", { timeZone: "UTC" }) : "–");
