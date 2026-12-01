import { useEffect, useState } from "react";
import { api, day, eur, type Summary } from "./api";

export function Overview({ onTrace }: { onTrace: (key: string) => void }) {
  const [s, setS] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.summary().then(setS, (e: Error) => setError(e.message)); }, []);
  if (error) return <p className="error">{error}</p>;
  if (!s) return <p className="muted">Loading…</p>;

  const failed = s.checks.filter((c) => !c.ok);
  const recv = s.openItemSummary.find((x) => x.side === "receivable");
  const pay = s.openItemSummary.find((x) => x.side === "payable");
  const count = (sev: string) => s.currentIssues.filter((i) => i.severity === sev).reduce((a, i) => a + i.count, 0);
  const decided = s.currentIssues.reduce((a, i) => a + i.decided, 0);

  return (
    <div className="stack">
      <div className={failed.length ? "banner bad" : "banner good"}>
        {failed.length ? `${failed.length} self-check(s) FAILED: do not rely on these numbers.` : `All ${s.checks.length} self-checks passed.`}
        <span className="muted"> Latest import run #{s.generatedFrom.latestRunId} · bank statement {day(s.bank.periodFrom)} – {day(s.bank.periodTo)}</span>
      </div>

      <div className="tiles">
        <Tile label="Open receivables" value={`${eur(recv?.openEurCents)} €`} note={`${recv?.overdue ?? 0} overdue at ${day(s.asOf)}`} />
        <Tile label="Open payables" value={`${eur(pay?.openEurCents)} €`} note={`${pay?.overdue ?? 0} overdue`} />
        <Tile label="Bank lines booked" value={`${s.bank.bookedCount} / ${s.bank.statementCount}`} note={`${s.bank.unbooked.length} not booked`} />
        <Tile label="Need a decision" value={String(count("error"))} note={`${count("warning")} to review · ${decided} decided`} />
      </div>

      <section>
        <h2>Self-checks</h2>
        <ul className="checks">
          {s.checks.map((c) => <li key={c.name} className={c.ok ? "ok" : "fail"}><b>{c.ok ? "✓" : "✗"}</b> {c.name} <span className="muted">{c.detail}</span></li>)}
        </ul>
      </section>

      <div className="two">
        <section>
          <h2>Receivables by status</h2>
          <table>
            <thead><tr><th>Status</th><th className="num">Documents</th><th className="num">Open €</th></tr></thead>
            <tbody>{recv?.statuses.map((x) => <tr key={x.status}><td>{x.label}</td><td className="num">{x.count}</td><td className="num">{eur(x.openEurCents)}</td></tr>)}</tbody>
          </table>
        </section>
        <section>
          <h2>Bank lines not booked</h2>
          <p className="muted">No opening or closing balance in the export: every statement line is either booked or listed here.</p>
          <table>
            <thead><tr><th>Transaction</th><th>Date</th><th className="num">Amount</th><th>Payer</th></tr></thead>
            <tbody>{s.bank.unbooked.map((u) => (
              <tr key={u.transactionId}><td><a onClick={() => onTrace(u.transactionId)}>{u.transactionId}</a></td><td>{day(u.bookingDate)}</td>
                <td className="num">{eur(u.amountCents)} {u.currency}</td><td>{u.counterpartyName}</td></tr>))}
            </tbody>
          </table>
        </section>
      </div>

      <section>
        <h2>Trial balance (EUR)</h2>
        <table>
          <thead><tr><th>Account</th><th>Name</th><th className="num">Debit</th><th className="num">Credit</th><th className="num">Balance</th></tr></thead>
          <tbody>{s.trialBalance.map((t) => (
            <tr key={t.account}><td>{t.account}</td><td>{t.name}</td><td className="num">{eur(t.debitCents)}</td><td className="num">{eur(t.creditCents)}</td><td className="num">{eur(t.balanceCents)}</td></tr>))}
          </tbody>
        </table>
      </section>
    </div>
  );
}

function Tile({ label, value, note }: { label: string; value: string; note: string }) {
  return <div className="tile"><div className="muted">{label}</div><div className="big">{value}</div><div className="muted">{note}</div></div>;
}
