import { useEffect, useState } from "react";
import { api, messageOf, type StatusPage } from "../api";
import { ago } from "../format";
import { Link } from "../router";
import { CheckStrip, Problem } from "../ui";
import { Figures, STATES } from "./monitors";

export function Status({ slug }: { slug: string }) {
  const [page, setPage] = useState<StatusPage | null>(null);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    const load = () => api<StatusPage>("GET", `/status/${encodeURIComponent(slug)}`, undefined, null).then((p) => { setPage(p); setProblem(""); document.title = `${p.name} status`; }, (e: unknown) => setProblem(messageOf(e)));
    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 60_000);
    return () => clearInterval(timer);
  }, [slug]);
  const down = page?.monitors.filter((m) => m.state === "down").length ?? 0;
  return (
    <main className="page status-page">
      {problem && !page && <h1>No status to show</h1>}
      <Problem>{problem}</Problem>
      {!page && !problem && <p className="quiet" role="status">Loading…</p>}
      {page && <>
        <p className="quiet">{page.name}</p>
        <h1 className={down ? "bad" : ""}>{page.monitors.length === 0 ? "Nothing is monitored yet" : down === 0 ? "Everything is working" : down === 1 ? "1 service is down" : `${down} services are down`}</h1>
        {page.monitors.map((m, i) => (
          <article className="monitor" key={i}>
            <div><h2>{m.name}</h2><p><span className={`tag ${STATES[m.state][1]}`}>{STATES[m.state][0]}</span></p></div>
            <CheckStrip checks={m.recent} />
            <Figures stats={m.stats} />
          </article>
        ))}
        <p className="hint">Figures cover the last 24 hours. Updated {ago(page.updatedAt)}.</p>
      </>}
      <footer>Made with <Link href="/">Tapwire</Link></footer>
    </main>
  );
}
