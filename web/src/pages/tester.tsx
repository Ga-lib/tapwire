import { useState } from "react";
import { api, messageOf, type SendResult } from "../api";
import { bytes, millis, toCurl } from "../format";
import { parseCurl } from "../curl";
import { go } from "../router";
import { Button, Code, CopyButton, emptyDraft, Field, Headers, Problem, RequestFields, requestFrom, Tabs, type Draft } from "../ui";

const EXAMPLE: Draft = {
  ...emptyDraft, url: "https://registry.npmjs.org/react/latest", headers: "Accept: application/json",
  assertions: [{ type: "status", equals: 200 }, { type: "latency", below: 2000 }, { type: "json", path: "name", equals: "react" }],
};

/** Kept while the tab is open, so moving between pages does not lose the request. */
let kept: Draft = emptyDraft;
export const takeDraft = () => kept;

export function Tester() {
  const [draft, setDraft] = useState(kept);
  const [result, setResult] = useState<SendResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [tab, setTab] = useState<"body" | "headers">("body");
  const [pasting, setPasting] = useState(false);
  const [command, setCommand] = useState("");
  const [pasteProblem, setPasteProblem] = useState("");
  const change = (next: Draft) => { kept = next; setDraft(next); };

  const run = async () => {
    setBusy(true);
    setProblem("");
    try {
      setResult(await api<SendResult>("POST", "/send", { request: requestFrom(draft), assertions: draft.assertions }));
    } catch (error) { setProblem(messageOf(error)); setResult(null); }
    setBusy(false);
  };
  const read = () => {
    try {
      change({ ...draft, ...parseCurl(command) });
      setPasting(false);
      setCommand("");
      setPasteProblem("");
    } catch (error) { setPasteProblem(messageOf(error)); }
  };
  let curl = "";
  try { if (draft.url) curl = toCurl(requestFrom(draft)); } catch { /* The form shows the problem on send. */ }

  return (
    <div className="page tester">
      <div className="row between"><h1>API tester</h1><Button aria-expanded={pasting} onClick={() => setPasting(!pasting)}>{pasting ? "Close" : "Paste a cURL command"}</Button></div>
      {pasting && (
        <form className="panel" onSubmit={(e) => { e.preventDefault(); read(); }}>
          <Field label="cURL command" hint="Most API docs have one. In a browser's Network tab, use Copy as cURL (bash).">{(id) => (
            <textarea id={id} rows={5} className="mono" required autoFocus autoCapitalize="none" spellCheck={false} placeholder={"curl https://api.example.com/orders \\\n  -H 'Accept: application/json'"} value={command} onChange={(e) => setCommand(e.target.value)} />
          )}</Field>
          <Problem>{pasteProblem}</Problem>
          <div className="row"><Button type="submit" kind="main">Fill in the request</Button></div>
        </form>
      )}
      <div className="split even">
        <form onSubmit={(e) => { e.preventDefault(); void run(); }}>
          <RequestFields draft={draft} onChange={change} />
          <Problem>{problem}</Problem>
          <div className="row">
            <Button kind="main" type="submit" busy={busy}>{busy ? "Sending…" : "Send request"}</Button>
            {!draft.url && <Button onClick={() => change(EXAMPLE)}>Fill in an example</Button>}
            {curl && <CopyButton kind="quiet" label="Copy as cURL" text={curl} />}
          </div>
        </form>
        <section className="answer" aria-live="polite" aria-label="Answer">
          {!result && <p className="quiet pad">The answer appears here. Requests are sent from Cloudflare's network, not from your browser, so CORS does not get in the way.</p>}
          {result && <>
            <p className="big-status"><b className={result.passed ? "good" : "bad"}>{result.status ?? "No answer"}</b> <span>{millis(result.ms)}</span> <span>{bytes(result.size)}</span></p>
            <ul className="results">{result.results.map((r, i) => <li key={i} className={r.ok ? "good" : "bad"}><b>{r.ok ? "Pass" : "Fail"}</b> {r.message}</li>)}</ul>
            {!result.error && <>
              <div className="row between">
                <Tabs label="Parts of the answer" value={tab} onChange={setTab} tabs={[{ id: "body", label: "Body" }, { id: "headers", label: `Headers (${result.headers.length})` }]} />
                <Button onClick={() => go("/monitors/new")}>Save as a monitor</Button>
              </div>
              {tab === "body" ? <><Code text={result.body} empty="The answer has no body." />{result.truncated && <p className="hint">Only the first 64 KB is shown.</p>}</> : <Headers list={result.headers} />}
            </>}
          </>}
        </section>
      </div>
    </div>
  );
}
