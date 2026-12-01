import { useEffect, useState } from "react";
import { api, day, eur, type Trace as TraceData } from "./api";

export function Trace({ initial, onTrace }: { initial: string; onTrace: (key: string) => void }) {
  const [key, setKey] = useState(initial);
  const [t, setT] = useState<TraceData | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setKey(initial);
    if (initial) api.trace(initial).then((r) => { setT(r); setError(null); }, (e: Error) => setError(e.message));
  }, [initial]);

  const unit = (fileName: string) => (fileName.endsWith(".json") ? "record" : "line");
  const nothing = t && !t.stagedInvoices.length && !t.stagedTx.length && !t.entries.length;

  return (
    <div className="stack">
      <form className="filters" onSubmit={(e) => { e.preventDefault(); onTrace(key.trim()); }}>
        <label>Where does this number come from? <input value={key} onChange={(e) => setKey(e.target.value)} placeholder="RE-2026-00194 or TX000410" /></label>
        <button type="submit">Trace</button>
      </form>
      {error && <p className="error">{error}</p>}
      {nothing && <p className="muted">Nothing found for “{t.key}”.</p>}
      {t && !nothing && (
        <>
          {(t.stagedInvoices.length > 0 || t.stagedTx.length > 0) && (
            <section>
              <h2>As received (every version, exactly as in the export)</h2>
              {[...t.stagedInvoices, ...t.stagedTx].map((s) => {
                const booked = "sourceRowId" in s && t.entries.some((e) => e.sourceRowId === s.sourceRowId && e.entryType !== "reversal" && !e.reversedBy);
                return (
                  <div key={`${s.sourceRow.sourceFile.fileName}-${s.sourceRow.rowNumber}`} className={`source ${booked ? "booked" : ""}`}>
                    <div className="muted">{s.sourceRow.sourceFile.fileName} {unit(s.sourceRow.sourceFile.fileName)} {s.sourceRow.rowNumber} ·
                      file {s.sourceRow.sourceFile.sha256.slice(0, 12)} · loaded in run #{s.sourceRow.sourceFile.firstImportRunId}{booked && <b> · this version is booked</b>}</div>
                    <code>{s.sourceRow.rawText}</code>
                  </div>
                );
              })}
            </section>
          )}
          <section>
            <h2>Bookings</h2>
            {t.entries.length === 0 && <p className="muted">Not booked: see the issues below.</p>}
            {t.entries.map((e) => (
              <div key={e.id} className={`entry ${e.reversedBy ? "reversed" : ""}`}>
                <div><b>#{e.id} {e.entryType}</b> {e.documentNo} · posted {day(e.postingDate)} (document {day(e.documentDate)}) · run #{e.bookedInRunId} · rule {e.ruleId}
                  {e.decisionId && <> · decision #{e.decisionId}</>}
                  {e.reversedBy && <span className="pill warning">reversed by #{e.reversedBy.id}</span>}
                  {e.reverses && <span className="pill info">reverses #{e.reverses.id}</span>}
                </div>
                <div className="muted">from {e.sourceRow.sourceFile.fileName} {unit(e.sourceRow.sourceFile.fileName)} {e.sourceRow.rowNumber}</div>
                <table className="lines">
                  <thead><tr><th>Account</th><th className="num">Debit €</th><th className="num">Credit €</th><th>Partner</th><th>Rule</th></tr></thead>
                  <tbody>{e.lines.map((l, i) => (
                    <tr key={i}><td>{l.account}</td><td className="num">{l.debitCents !== "0" ? eur(l.debitCents) : ""}</td><td className="num">{l.creditCents !== "0" ? eur(l.creditCents) : ""}</td>
                      <td>{l.partnerNo}{l.documentNo && l.documentNo !== e.documentNo && <> settles <a onClick={() => onTrace(l.documentNo!)}>{l.documentNo}</a></>}</td>
                      <td className="muted">{l.ruleNote}</td></tr>))}
                  </tbody>
                </table>
              </div>
            ))}
          </section>
          <section>
            <h2>Issues</h2>
            {t.issues.length === 0 && <p className="muted">None.</p>}
            <ul className="issues">{t.issues.map((i) => {
              const current = i.lastSeenRunId === t.latestRunId;
              return <li key={i.id}><span className={`pill ${i.severity}`}>{i.severity}</span> {!current && <span className="pill">no longer current</span>} <b>{i.ruleId}</b>: {i.message}</li>;
            })}</ul>
          </section>
        </>
      )}
    </div>
  );
}
