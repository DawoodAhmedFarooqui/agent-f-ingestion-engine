import { Fragment, useCallback, useEffect, useState } from "react";
import { api, type Issue } from "./api";

const SPECIFIC: Record<string, string> = { PAYMENT_UNIDENTIFIED: "assign_to_invoice", INVOICE_VERSION_CONFLICT: "choose_version" };

export function Issues({ onTrace }: { onTrace: (key: string) => void }) {
  const [severity, setSeverity] = useState("error");
  const [undecided, setUndecided] = useState(false);
  const [issues, setIssues] = useState<Issue[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    api.issues({ severity, undecided }).then(setIssues, (e: Error) => setError(e.message));
  }, [severity, undecided]);
  useEffect(load, [load]);

  return (
    <div className="stack">
      <div className="filters">
        <label>Severity <select value={severity} onChange={(e) => setSeverity(e.target.value)}>
          <option value="error">errors (not booked until decided)</option>
          <option value="warning">warnings (booked, review)</option>
          <option value="info">info (handled by a rule)</option>
          <option value="">all</option>
        </select></label>
        <label><input type="checkbox" checked={undecided} onChange={(e) => setUndecided(e.target.checked)} /> only undecided</label>
        {issues && <span className="muted">{issues.length} current issue(s)</span>}
      </div>
      {notice && <div className="banner good">{notice}</div>}
      {error && <p className="error">{error}</p>}
      <table>
        <thead><tr><th>#</th><th>Rule</th><th>Concerns</th><th>What was found</th><th>Decision</th></tr></thead>
        <tbody>
          {issues?.map((i) => (
            <Fragment key={i.id}>
              <tr className={`sev-${i.severity}`}>
                <td>{i.id}</td>
                <td><span className={`pill ${i.severity}`}>{i.severity}</span> {i.ruleId}</td>
                <td>{i.entityType === "invoice" || i.entityType === "bank_transaction" ? <a onClick={() => onTrace(i.entityKey)}>{i.entityKey}</a> : i.entityKey}</td>
                <td className="message">{i.message}</td>
                <td>{i.decision
                  ? <span>#{i.decision.id} {i.decision.decisionType}<br /><span className="muted">{i.decision.decidedBy}: {i.decision.reason}</span></span>
                  : <button onClick={() => setOpen(open === i.id ? null : i.id)}>Decide…</button>}
                  {i.decision && <WithdrawButton decisionId={i.decision.id} onDone={(msg) => { setNotice(msg); load(); }} />}
                </td>
              </tr>
              {open === i.id && (
                <tr><td colSpan={5}>
                  <DecisionForm issue={i} onDone={(msg) => { setOpen(null); setNotice(msg); load(); }} />
                </td></tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DecisionForm({ issue, onDone }: { issue: Issue; onDone: (msg: string) => void }) {
  const specific = SPECIFIC[issue.ruleId];
  const [type, setType] = useState(specific ?? "acknowledge");
  const [invoiceNo, setInvoiceNo] = useState("");
  const [rows, setRows] = useState<{ row: string; rawText: string }[]>([]);
  const [row, setRow] = useState("");
  const [reason, setReason] = useState("");
  const [by, setBy] = useState(localStorage.getItem("decidedBy") ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (type === "choose_version") api.issueRows(issue.id).then(setRows, () => setRows([])); }, [type, issue.id]);

  const submit = async () => {
    setBusy(true); setError(null);
    localStorage.setItem("decidedBy", by);
    try {
      const r = await api.decide(issue.id, { type, invoiceNo: invoiceNo || undefined, row: row || undefined, reason, decidedBy: by });
      onDone(`Decision #${r.decision.id} recorded and applied in run #${r.run.runId}: ` +
        `${r.run.payments?.payments ?? 0} payment(s) and ${r.run.booking?.booked ?? 0} invoice(s) newly booked; ${r.run.payments?.notBooked ?? 0} bank lines still not booked.`);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="form">
      <label>Decision <select value={type} onChange={(e) => setType(e.target.value)}>
        {specific && <option value={specific}>{specific === "assign_to_invoice" ? "assign this payment to an invoice" : "choose the valid version"}</option>}
        <option value="acknowledge">acknowledge: seen, leave as it is</option>
      </select></label>
      {type === "assign_to_invoice" && <label>Invoice <input value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} placeholder="RE-2026-…" /></label>}
      {type === "choose_version" && (
        <label>Version <select value={row} onChange={(e) => setRow(e.target.value)}>
          <option value="">choose…</option>
          {rows.map((r) => <option key={r.row} value={r.row}>{r.row}: {r.rawText}</option>)}
        </select></label>
      )}
      <label>Reason <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="why, for the audit trail" /></label>
      <label>Decided by <input value={by} onChange={(e) => setBy(e.target.value)} placeholder="your name" /></label>
      <button disabled={busy} onClick={submit}>{busy ? "Applying…" : "Record and apply"}</button>
      {error && <span className="error">{error}</span>}
    </div>
  );
}

function WithdrawButton({ decisionId, onDone }: { decisionId: string; onDone: (msg: string) => void }) {
  const [error, setError] = useState<string | null>(null);
  const withdraw = async () => {
    const reason = window.prompt("Why is this decision withdrawn? Bookings it caused will be reversed.");
    if (!reason) return;
    try {
      const r = await api.withdraw(decisionId, { reason, withdrawnBy: localStorage.getItem("decidedBy") || "finance lead" });
      onDone(`Decision #${decisionId} withdrawn; run #${r.run.runId} reversed ${r.run.payments?.reversed ?? 0} payment booking(s).`);
    } catch (e) { setError((e as Error).message); }
  };
  return <><br /><button className="link" onClick={withdraw}>withdraw</button>{error && <span className="error"> {error}</span>}</>;
}
