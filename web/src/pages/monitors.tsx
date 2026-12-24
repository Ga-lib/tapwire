import { useCallback, useEffect, useState } from "react";
import { api, messageOf, type Monitor, type MonitorDetail, type MonitorInput } from "../api";
import { ago, duration, millis, moment, percent } from "../format";
import { go, Link } from "../router";
import { useSession } from "../session";
import { Button, Check, CheckStrip, ConfirmButton, draftFrom, Field, Problem, RequestFields, requestFrom, type Draft } from "../ui";
import { takeDraft } from "./tester";

export const STATES = { up: ["Up", "good"], down: ["Down", "bad"], pending: ["Checking", ""] } as const;

export function Figures({ stats }: { stats: Monitor["stats"] }) {
  return (
    <dl className="figures">
      <div><dt>Uptime</dt><dd>{percent(stats.uptime)}</dd></div>
      <div><dt>Typical speed</dt><dd>{millis(stats.p50)}</dd></div>
      <div><dt>Slowest 5%</dt><dd>{millis(stats.p95)}</dd></div>
    </dl>
  );
}

export function Monitors({ id }: { id?: string }) {
  if (id === "new") return <div className="page"><h1>New monitor</h1><MonitorForm onDone={(m) => go(`/monitors/${m.id}`)} /></div>;
  if (id) return <MonitorPage key={id} id={id} />;
  return <MonitorList />;
}

function MonitorList() {
  const { workspace } = useSession();
  const [monitors, setMonitors] = useState<Monitor[] | null>(null);
  const [problem, setProblem] = useState("");
  const load = useCallback(() => api<{ monitors: Monitor[] }>("GET", "/monitors").then((r) => { setMonitors(r.monitors); setProblem(""); }, (e: unknown) => setProblem(messageOf(e))), []);
  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 60_000);
    return () => clearInterval(timer);
  }, [load]);

  return (
    <div className="page">
      <div className="row between title"><h1>Monitors</h1>{monitors && monitors.length > 0 && <Link className="button main" href="/monitors/new">New monitor</Link>}</div>
      <Problem>{problem}</Problem>
      {!monitors && !problem && <p className="quiet" role="status">Loading…</p>}
      {monitors?.length === 0 && <div className="empty"><p>A monitor sends a request on a schedule, runs your checks, and tells you when they fail twice in a row.</p><Link className="button main" href="/monitors/new">Create a monitor</Link></div>}
      {monitors?.map((m) => (
        <article className="monitor" key={m.id}>
          <div><h2><Link href={`/monitors/${m.id}`}>{m.name}</Link></h2><p><span className={`tag ${STATES[m.state][1]}`}>{STATES[m.state][0]}</span> <span className="quiet">every {m.intervalMinutes} min</span></p></div>
          <CheckStrip checks={m.recent} />
          <Figures stats={m.stats} />
        </article>
      ))}
      {monitors?.some((m) => m.public) && <p className="hint">{workspace.slug
        ? <>Your public status page is at <Link href={`/status/${workspace.slug}`}>/status/{workspace.slug}</Link>.</>
        : <>To share a status page, choose its address in <Link href="/settings">your workspace</Link>.</>}</p>}
    </div>
  );
}

function MonitorPage({ id }: { id: string }) {
  const [monitor, setMonitor] = useState<MonitorDetail | null>(null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    let current = true;
    api<MonitorDetail>("GET", `/monitors/${id}`).then((m) => { if (current) setMonitor(m); }, (e: unknown) => { if (current) setProblem(messageOf(e)); });
    return () => { current = false; };
  }, [id]);

  const run = async () => {
    setBusy(true);
    try { setMonitor(await api<MonitorDetail>("POST", `/monitors/${id}/run`)); setProblem(""); } catch (error) { setProblem(messageOf(error)); }
    setBusy(false);
  };
  const remove = async () => {
    try { await api("DELETE", `/monitors/${id}`); go("/monitors"); } catch (error) { setProblem(messageOf(error)); }
  };
  const back = <Link className="back shown" href="/monitors">All monitors</Link>;
  if (!monitor) return <div className="page">{back}{problem ? <Problem>{problem}</Problem> : <p className="quiet" role="status">Loading…</p>}</div>;
  if (editing) return <div className="page"><h1>Edit {monitor.name}</h1><MonitorForm monitor={monitor} onCancel={() => setEditing(false)} onDone={(m) => { setMonitor(m); setEditing(false); }} /></div>;
  const last = monitor.recent.at(-1);
  return (
    <div className="page">
      {back}
      <div className="row between title">
        <div><h1>{monitor.name}</h1><p className="mono small">{monitor.request.method} {monitor.request.url}</p></div>
        <div className="row"><Button kind="main" busy={busy} onClick={run}>{busy ? "Checking…" : "Check now"}</Button><Button onClick={() => setEditing(true)}>Edit</Button></div>
      </div>
      <Problem>{problem}</Problem>
      <p className={`verdict ${STATES[monitor.state][1]}`}><b>{STATES[monitor.state][0]}.</b> {last && `Last checked ${ago(last.at)}. `}{last?.reason}</p>
      <h2>Last 24 hours</h2>
      <CheckStrip checks={monitor.recent} />
      <Figures stats={monitor.stats} />
      <h2>Last 7 days</h2>
      <Figures stats={monitor.week} />
      <h2>Incidents</h2>
      {monitor.incidents.length === 0 ? <p className="quiet">None so far.</p> : (
        <ul className="incidents">{monitor.incidents.map((i) => <li key={i.startedAt}><p><b>{moment(i.startedAt)}</b>, {i.endedAt ? `lasted ${duration(i.endedAt - i.startedAt)}` : "still open"}</p><p className="small">{i.reason}</p></li>)}</ul>
      )}
      <ConfirmButton confirm="Delete monitor and history" onConfirm={remove}>Delete monitor</ConfirmButton>
    </div>
  );
}

function MonitorForm({ monitor, onDone, onCancel }: { monitor?: MonitorDetail; onDone: (monitor: MonitorDetail) => void; onCancel?: () => void }) {
  const [draft, setDraft] = useState<Draft>(() => (monitor ? draftFrom(monitor.request, monitor.assertions) : takeDraft()));
  const [name, setName] = useState(monitor?.name ?? "");
  const [every, setEvery] = useState(monitor?.intervalMinutes ?? 5);
  const [alertUrl, setAlertUrl] = useState(monitor?.alertUrl ?? "");
  const [shared, setShared] = useState(monitor?.public ?? false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const save = async () => {
    setBusy(true);
    setProblem("");
    try {
      const input: MonitorInput = { name, request: requestFrom(draft), assertions: draft.assertions, intervalMinutes: every as 5, alertUrl: alertUrl.trim() || null, public: shared };
      onDone(await api<MonitorDetail>(monitor ? "PUT" : "POST", monitor ? `/monitors/${monitor.id}` : "/monitors", input));
    } catch (error) { setProblem(messageOf(error)); setBusy(false); }
  };
  return (
    <form className="narrow" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <div className="pair wide-first">
        <Field label="Name">{(f) => <input id={f} required maxLength={60} placeholder="Shop API" value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        <Field label="Check every">{(f) => <select id={f} value={every} onChange={(e) => setEvery(Number(e.target.value))}><option value={5}>5 minutes</option><option value={15}>15 minutes</option><option value={60}>Hour</option></select>}</Field>
      </div>
      <RequestFields draft={draft} onChange={setDraft} />
      <Field label="Alert webhook" hint="Optional. Paste a Slack or Discord webhook URL. It is called when the monitor goes down and when it is back.">{(f) => <input id={f} className="mono" inputMode="url" autoCapitalize="none" spellCheck={false} placeholder="https://hooks.slack.com/services/…" value={alertUrl} onChange={(e) => setAlertUrl(e.target.value)} />}</Field>
      <Check label="Show on my public status page" hint="Visitors see the name, state and speed, never the URL." checked={shared} onChange={setShared} />
      <Problem>{problem}</Problem>
      <div className="row"><Button kind="main" type="submit" busy={busy}>{busy ? "Running the first check…" : monitor ? "Save changes" : "Create monitor"}</Button>{onCancel ? <Button kind="quiet" onClick={onCancel}>Cancel</Button> : <Link className="button quiet" href="/monitors">Cancel</Link>}</div>
    </form>
  );
}
