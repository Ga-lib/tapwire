import { useCallback, useEffect, useRef, useState } from "react";
import { api, messageOf, type Captured, type CapturedDetail, type CapturedPage, type Delivery, type Endpoint, type EndpointDetail } from "../api";
import { ago, bytes, clock, millis, moment, toCurl } from "../format";
import { go, Link } from "../router";
import { Button, Code, ConfirmButton, CopyButton, Field, Headers, Problem, Tabs } from "../ui";
import { EndpointSettings } from "./endpoint-settings";
import { useLive } from "../live";

const SIGNATURES: Record<Captured["signature"], [string, string]> = {
  off: ["", ""], valid: ["Signature valid", "good"], invalid: ["Bad signature", "bad"], missing: ["No signature", "bad"], expired: ["Old signature", "bad"],
};

export function Inbox({ endpointId, requestId }: { endpointId?: string; requestId?: string }) {
  const [endpoints, setEndpoints] = useState<Endpoint[] | null>(null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ endpoints: Endpoint[] }>("GET", "/endpoints").then((r) => setEndpoints(r.endpoints), (e: unknown) => setProblem(messageOf(e)));
  }, []);
  const first = endpoints?.[0]?.id;
  useEffect(() => { if (!endpointId && first) go(`/inbox/${first}`, { replace: true }); }, [endpointId, first]);

  const add = async () => {
    setBusy(true);
    setProblem("");
    try {
      const made = await api<EndpointDetail>("POST", "/endpoints", { name: `Endpoint ${(endpoints?.length ?? 0) + 1}` });
      setEndpoints([...(endpoints ?? []), made]);
      go(`/inbox/${made.id}`);
    } catch (error) { setProblem(messageOf(error)); }
    setBusy(false);
  };

  if (!endpoints) return <div className="page">{problem ? <Problem>{problem}</Problem> : <p className="quiet" role="status">Loading…</p>}</div>;
  const endpoint = endpoints.find((e) => e.id === endpointId);
  return (
    <div className={`page inbox ${requestId ? "reading" : ""}`}>
      <div className="switcher">
        <nav aria-label="Endpoints">
          {endpoints.map((e) => <Link key={e.id} href={`/inbox/${e.id}`} aria-current={e.id === endpointId ? "page" : undefined}>{e.name}</Link>)}
        </nav>
        <Button kind="quiet" busy={busy} onClick={add}>New endpoint</Button>
      </div>
      <Problem>{problem}</Problem>
      {endpoint && (
        <EndpointView key={endpoint.id} endpoint={endpoint} requestId={requestId}
          onRename={(name) => setEndpoints(endpoints.map((e) => (e.id === endpoint.id ? { ...e, name } : e)))}
          onDelete={() => { setEndpoints(endpoints.filter((e) => e.id !== endpoint.id)); go("/inbox", { replace: true }); }} />
      )}
      {!endpoint && endpoints.length === 0 && <div className="empty"><h1>No endpoints yet</h1><p>An endpoint is a URL that records every request sent to it.</p><Button kind="main" busy={busy} onClick={add}>Create an endpoint</Button></div>}
      {!endpoint && endpoints.length > 0 && endpointId && <div className="empty"><h1>This endpoint does not exist</h1><p>It may have been deleted. Choose another one above.</p></div>}
    </div>
  );
}

function EndpointView({ endpoint, requestId, onRename, onDelete }: { endpoint: Endpoint; requestId?: string; onRename: (name: string) => void; onDelete: () => void }) {
  const [list, setList] = useState<Captured[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [q, setQ] = useState("");
  const [method, setMethod] = useState("");
  const [signature, setSignature] = useState("");
  const [problem, setProblem] = useState("");
  const [settings, setSettings] = useState(false);
  const [sending, setSending] = useState(false);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [delivery, setDelivery] = useState<Delivery | null>(null);
  const filtered = q !== "" || method !== "" || signature !== "";
  const filters = useRef({ filtered, query: "" });
  const call = useRef(0);
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  if (method) params.set("method", method);
  if (signature) params.set("signature", signature);
  const query = params.toString();
  useEffect(() => { filters.current = { filtered, query }; });

  const load = useCallback(async (before?: number) => {
    const mine = ++call.current;
    const { query } = filters.current;
    try {
      const page = await api<CapturedPage>("GET", `/endpoints/${endpoint.id}/requests?${query}${before ? `&before=${before}` : ""}`);
      if (mine !== call.current) return; // A newer search has started.
      setList((old) => (before ? [...old, ...page.requests] : page.requests));
      setNext(page.next);
      setProblem("");
    } catch (error) { if (mine === call.current) setProblem(messageOf(error)); }
    setLoaded(true);
  }, [endpoint.id]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), query ? 250 : 0);
    return () => clearTimeout(timer);
  }, [load, query]);

  const live = useLive(endpoint.id, {
    onOpen: () => void load(),
    onMessage: (message) => {
      if (message.type === "cleared") { setList([]); setNext(null); }
      if (message.type === "delivery") setDelivery(message.delivery);
      if (message.type === "request") {
        const { request } = message;
        setFresh((old) => new Set(old).add(request.id));
        // The server knows how to match a search, so ask it instead of guessing here.
        if (filters.current.filtered) void load();
        else setList((old) => (old.some((r) => r.id === request.id) ? old : [request, ...old].slice(0, 200)));
      }
    },
  });

  const sample = async () => {
    setSending(true);
    try { await api("POST", `/endpoints/${endpoint.id}/sample`); setProblem(""); } catch (error) { setProblem(messageOf(error)); }
    setSending(false);
  };
  const clear = async () => {
    try { await api("DELETE", `/endpoints/${endpoint.id}/requests`); setList([]); setNext(null); go(`/inbox/${endpoint.id}`); } catch (error) { setProblem(messageOf(error)); }
  };

  return (
    <>
      <section className="url-bar">
        <div>
          <h1>{endpoint.name}</h1>
          <p className="url mono">{endpoint.url}</p>
        </div>
        <div className="row">
          <CopyButton text={endpoint.url} label="Copy URL" kind="main" />
          <Button busy={sending} onClick={sample}>Send a sample</Button>
          <Button aria-expanded={settings} onClick={() => setSettings(!settings)}>{settings ? "Close settings" : "Settings"}</Button>
        </div>
      </section>
      {settings && <EndpointSettings id={endpoint.id} onSaved={(saved) => onRename(saved.name)} onDelete={onDelete} />}
      <Tape list={list} state={live} />
      <Problem>{problem}</Problem>
      <div className="split">
        <section className="list" aria-label="Requests">
          <div className="filters">
            <input type="search" aria-label="Search requests" placeholder="Search path, headers or body" value={q} onChange={(e) => setQ(e.target.value)} />
            <select aria-label="Method" value={method} onChange={(e) => setMethod(e.target.value)}>
              <option value="">Any method</option>
              {["POST", "GET", "PUT", "PATCH", "DELETE"].map((m) => <option key={m}>{m}</option>)}
            </select>
            <select aria-label="Signature" value={signature} onChange={(e) => setSignature(e.target.value)}>
              <option value="">Any signature</option>
              {(["valid", "invalid", "missing", "expired"] as const).map((s) => <option key={s} value={s}>{SIGNATURES[s][0]}</option>)}
            </select>
          </div>
          {list.length > 0 ? (
            <ol>
              {list.map((r) => (
                <li key={r.id} className={fresh.has(r.id) ? "fresh" : ""} onAnimationEnd={() => setFresh((old) => new Set([...old].filter((id) => id !== r.id)))}>
                  <Link href={`/inbox/${endpoint.id}/${r.id}`} aria-current={r.id === requestId ? "true" : undefined}>
                    <span className="mono method">{r.method}</span>
                    <span className="mono path">{r.path}</span>
                    <time dateTime={new Date(r.at).toISOString()}>{clock(r.at)}</time>
                    <span className="meta">{bytes(r.size)}{r.signature !== "off" && <span className={`tag ${SIGNATURES[r.signature][1]}`}>{SIGNATURES[r.signature][0]}</span>}</span>
                  </Link>
                </li>
              ))}
            </ol>
          ) : loaded && !problem && (filtered
            ? <p className="quiet pad">Nothing matches this search.</p>
            : <div className="pad"><p>Waiting for the first request.</p><p className="quiet">Send one from a terminal, or press Send a sample.</p><Code text={`curl ${endpoint.url} \\\n  -d '{"hello":"tapwire"}'`} /></div>)}
          <div className="list-end">
            {next && <Button onClick={() => load(next)}>Show older</Button>}
            {list.length > 0 && !filtered && <ConfirmButton confirm="Delete all requests" onConfirm={clear}>Clear inbox</ConfirmButton>}
          </div>
        </section>
        <section className="detail" aria-label="Request details">
          {requestId ? <RequestView key={requestId} endpointId={endpoint.id} id={requestId} update={delivery} /> : list.length > 0 && <p className="quiet pad">Choose a request to read it.</p>}
        </section>
      </div>
    </>
  );
}

/** The last hour on a line, one mark for each request. */
function Tape({ list, state }: { list: Captured[]; state: "connecting" | "live" | "waiting" }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 5000); return () => clearInterval(timer); }, []);
  const hour = 3_600_000;
  const recent = list.filter((r) => now - r.at < hour);
  return (
    <div className="tape">
      <svg viewBox="0 0 1000 28" preserveAspectRatio="none" role="img" aria-label={`${recent.length} requests in the last hour`}>
        <path className="wire" d="M0 14H1000" />
        {recent.map((r) => <rect key={r.id} x={Math.min(996, 1000 - ((now - r.at) / hour) * 1000)} y="2" width="3" height="24" className={SIGNATURES[r.signature][1] === "bad" ? "bad" : "tap"} />)}
      </svg>
      <p><span>1 h ago</span><span>{recent.length} in the last hour</span><span className={`live ${state === "live" ? "is-live" : ""}`} role="status">{state === "live" ? "Live" : state === "waiting" ? "Reconnecting" : "Connecting"}</span></p>
    </div>
  );
}

function RequestView({ endpointId, id, update }: { endpointId: string; id: string; update: Delivery | null }) {
  const [request, setRequest] = useState<CapturedDetail | null>(null);
  const [problem, setProblem] = useState("");
  const [tab, setTab] = useState<"body" | "headers" | "deliveries">("body");
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    api<CapturedDetail>("GET", `/endpoints/${endpointId}/requests/${id}`).then((r) => { if (current) setRequest(r); }, (e: unknown) => { if (current) setProblem(messageOf(e)); });
    return () => { current = false; };
  }, [endpointId, id]);

  // Live updates replace the older copy of the same delivery.
  const saved = request?.deliveries ?? [];
  const deliveries = update?.requestId === id ? [update, ...saved.filter((d) => d.id !== update.id)] : saved;

  const replay = async () => {
    setBusy(true);
    setProblem("");
    try {
      const url = /^[a-z][a-z0-9+.-]*:/i.test(target) ? target : `https://${target}`;
      const made = await api<Delivery>("POST", `/endpoints/${endpointId}/requests/${id}/replay`, { url });
      setRequest((r) => r && { ...r, deliveries: [made, ...r.deliveries.filter((d) => d.id !== made.id)] });
      setTab("deliveries");
    } catch (error) { setProblem(messageOf(error)); }
    setBusy(false);
  };

  const back = <Link className="back" href={`/inbox/${endpointId}`}>Back to the list</Link>;
  if (!request) return <div className="pad">{back}{problem ? <Problem>{problem}</Problem> : <p className="quiet" role="status">Loading…</p>}</div>;
  const url = `${location.origin}/h/${endpointId}${request.path === "/" ? "" : request.path}${request.query}`;
  return (
    <article>
      {back}
      <h2 className="mono">{request.method} {request.path}{request.query}</h2>
      <p className="quiet">{moment(request.at)}, {ago(request.at)}. {bytes(request.size)}{request.contentType && `, ${request.contentType}`}</p>
      {request.signature !== "off" && <p className={`verdict ${SIGNATURES[request.signature][1]}`}><b>{SIGNATURES[request.signature][0]}.</b> {request.signatureDetail}</p>}
      <div className="row between">
        <Tabs label="Parts of the request" value={tab} onChange={setTab} tabs={[
          { id: "body", label: "Body" }, { id: "headers", label: `Headers (${request.headers.length})` }, { id: "deliveries", label: `Deliveries (${deliveries.length})` },
        ]} />
        {request.encoding === "text" && <CopyButton kind="quiet" label="Copy as cURL" text={toCurl({ method: request.method, url, headers: request.headers, body: request.body })} />}
      </div>
      {tab === "body" && <>{request.encoding === "base64" && <p className="hint">This body is binary, so it is shown as base64.</p>}<Code text={request.body} empty="This request has no body." /></>}
      {tab === "headers" && <Headers list={request.headers} />}
      {tab === "deliveries" && (deliveries.length === 0
        ? <p className="quiet">Not sent anywhere yet. Replay it below, or turn on forwarding in the endpoint settings.</p>
        : <ul className="deliveries">{deliveries.map((d) => (
          <li key={d.id}>
            <p><span className={`tag ${d.state === "delivered" ? "good" : d.state === "failed" ? "bad" : ""}`}>{d.state === "pending" ? "Retrying" : d.state === "delivered" ? "Delivered" : "Failed"}</span> {d.kind === "replay" ? "Replay" : "Forward"}, {d.status ?? "no answer"} in {millis(d.ms)}</p>
            <p className="mono small">{d.target}</p>
            {d.error && <p className="small">{d.error}</p>}
            {d.nextAt && <p className="small quiet">Attempt {d.attempts} of 5. Next one at {clock(d.nextAt)}.</p>}
          </li>))}</ul>)}
      <form className="replay" onSubmit={(e) => { e.preventDefault(); void replay(); }}>
        <Field label="Replay to" hint="Sends the same method, headers and body.">{(fid) => <input id={fid} className="mono" type="text" inputMode="url" autoCapitalize="none" spellCheck={false} required placeholder="https://staging.example.com/webhooks" value={target} onChange={(e) => setTarget(e.target.value)} />}</Field>
        <Button type="submit" busy={busy}>{busy ? "Sending…" : "Replay"}</Button>
      </form>
      <Problem>{problem}</Problem>
    </article>
  );
}
