import { useEffect, useState } from "react";
import { api, day, eur, type OpenItem } from "./api";

const STATUSES = ["", "open", "part_paid", "overpaid", "paid_fx_difference", "credit_note", "paid"];

export function OpenItems({ onTrace }: { onTrace: (key: string) => void }) {
  const [side, setSide] = useState("receivable");
  const [status, setStatus] = useState("open");
  const [q, setQ] = useState("");
  const [data, setData] = useState<{ total: number; items: OpenItem[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const t = setTimeout(() => api.openItems({ side, status, q }).then(setData, (e: Error) => setError(e.message)), 200);
    return () => clearTimeout(t);
  }, [side, status, q]);

  return (
    <div className="stack">
      <div className="filters">
        <label>Side <select value={side} onChange={(e) => setSide(e.target.value)}><option value="receivable">customers (receivables)</option><option value="payable">suppliers (payables)</option></select></label>
        <label>Status <select value={status} onChange={(e) => setStatus(e.target.value)}>{STATUSES.map((s) => <option key={s} value={s}>{s || "all"}</option>)}</select></label>
        <label>Search <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="document or partner no." /></label>
        {data && <span className="muted">{data.total} document(s){data.total > data.items.length ? `, first ${data.items.length} shown` : ""}</span>}
      </div>
      {error && <p className="error">{error}</p>}
      <table>
        <thead><tr><th>Document</th><th>Partner</th><th>Date</th><th>Due</th><th className="num">Gross €</th><th className="num">Paid €</th><th className="num">Open €</th><th>Status</th><th className="num">Days overdue</th></tr></thead>
        <tbody>{data?.items.map((o) => (
          <tr key={o.documentNo}>
            <td><a onClick={() => onTrace(o.documentNo)}>{o.documentNo}</a></td><td>{o.partnerNo}</td><td>{day(o.documentDate)}</td><td>{day(o.dueDate)}</td>
            <td className="num">{eur(o.grossEurCents)}{o.currency !== "EUR" && <span className="muted"> ({eur(o.grossOriginalCents)} {o.currency})</span>}</td>
            <td className="num">{eur(o.paidEurCents)}</td><td className="num"><b>{eur(o.openEurCents)}</b></td><td>{o.status}</td><td className="num">{o.daysOverdue ?? ""}</td>
          </tr>))}
        </tbody>
      </table>
    </div>
  );
}
