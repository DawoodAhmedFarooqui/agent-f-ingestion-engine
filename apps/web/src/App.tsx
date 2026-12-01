import { useEffect, useState } from "react";
import { Issues } from "./Issues";
import { OpenItems } from "./OpenItems";
import { Overview } from "./Overview";
import { Trace } from "./Trace";

const TABS = ["Overview", "Issues", "Open items", "Trace"] as const;
type Tab = (typeof TABS)[number];
const SLUG: Record<Tab, string> = { Overview: "overview", Issues: "issues", "Open items": "open-items", Trace: "trace" };

/** The URL hash holds the view (#issues, #trace=RE-2026-00194), so a view can be bookmarked or shared. */
function fromHash(): { tab: Tab; key: string } {
  const [slug, key = ""] = decodeURIComponent(window.location.hash.slice(1)).split("=");
  const tab = TABS.find((t) => SLUG[t] === slug) ?? "Overview";
  return { tab, key };
}

export function App() {
  const [{ tab, key }, setView] = useState(fromHash);
  useEffect(() => {
    const onHash = () => setView(fromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const go = (t: Tab, k = "") => { window.location.hash = k ? `${SLUG[t]}=${encodeURIComponent(k)}` : SLUG[t]; };
  const trace = (k: string) => go("Trace", k);

  return (
    <div className="app">
      <header>
        <div><b>Nordlicht Werkzeuge GmbH</b> <span className="muted">· migration review</span></div>
        <nav>{TABS.map((t) => <button key={t} className={t === tab ? "active" : ""} onClick={() => go(t)}>{t}</button>)}</nav>
      </header>
      <main>
        {tab === "Overview" && <Overview onTrace={trace} />}
        {tab === "Issues" && <Issues onTrace={trace} />}
        {tab === "Open items" && <OpenItems onTrace={trace} />}
        {tab === "Trace" && <Trace initial={key} onTrace={trace} />}
      </main>
    </div>
  );
}
