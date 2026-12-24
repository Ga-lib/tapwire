import { useState } from "react";
import { api, messageOf, type Workspace } from "../api";
import { Link } from "../router";
import { Button, Code, Field, Problem } from "../ui";

const EXAMPLE = '{"type":"payment_intent.succeeded","data":{"object":{"amount":4200,"currency":"usd","status":"succeeded"}}}';

export function Home({ signedIn, onEnter }: { signedIn: boolean; onEnter: (key: string, workspace: Workspace, to?: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [asking, setAsking] = useState(false);
  const [typed, setTyped] = useState("");

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setProblem("");
    try { await work(); } catch (error) { setProblem(messageOf(error)); setBusy(false); }
  };
  const create = () => run(async () => {
    const { key, workspace } = await api<{ key: string; workspace: Workspace }>("POST", "/workspaces", undefined, null);
    const endpoint = await api<{ id: string }>("POST", "/endpoints", { name: "My first endpoint" }, key);
    onEnter(key, workspace, `/inbox/${endpoint.id}`);
  });
  const open = () => run(async () => {
    const key = typed.trim();
    onEnter(key, await api<Workspace>("GET", "/workspace", undefined, key));
  });

  return (
    <div className="home">
      <section className="hero">
        <div>
          <h1>See every webhook the moment it lands</h1>
          <p className="lead">Get a URL, point Stripe, GitHub or your own service at it, and read each request live. Then check its signature, replay it, or forward it with retries.</p>
          <div className="row">
            {signedIn
              ? <Link className="button main" href="/inbox">Open my inbox</Link>
              : <Button kind="main" busy={busy} onClick={create}>{busy ? "Creating…" : "Create my webhook URL"}</Button>}
            {!signedIn && !asking && <Button kind="quiet" onClick={() => setAsking(true)}>I have a workspace key</Button>}
          </div>
          {!signedIn && <p className="hint">Free, with no sign-up.</p>}
          {asking && !signedIn && (
            <form className="key-form" onSubmit={(e) => { e.preventDefault(); void open(); }}>
              <Field label="Workspace key">{(id) => <input id={id} className="mono" autoComplete="off" autoCapitalize="none" spellCheck={false} required autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="tw_…" />}</Field>
              <Button type="submit" busy={busy}>Open workspace</Button>
            </form>
          )}
          <Problem>{problem}</Problem>
        </div>
        <figure className="specimen">
          <figcaption>Example request</figcaption>
          <p className="specimen-line"><b>POST</b> /payments <span className="tag good">Signature valid</span></p>
          <Code text={EXAMPLE} />
          <p className="specimen-line">Forwarded to api.example.com <span className="tag good">200 in 84 ms</span></p>
        </figure>
      </section>
      <section className="tools" aria-label="What Tapwire does">
        <article><h2>Inbox</h2><p>Search by any text, compare two requests and spot events that were sent twice. Signature checks for GitHub, Stripe, Shopify, Slack and others say what is wrong.</p></article>
        <article><h2>Tester</h2><p>Paste a cURL command or fill in the form, then check the status, speed, headers or a JSON value. Save it as a monitor when it works.</p></article>
        <article><h2>Monitors</h2><p>Run the same checks every 5 minutes. Get an alert in Slack or Discord, and share a public status page.</p></article>
        <article><h2>Terminal</h2><p>Bring live webhooks to your own machine, with no tunnel to set up. The <Link href="/docs">docs</Link> show the command.</p></article>
      </section>
      <footer><a href="https://github.com/Ga-lib/tapwire">Source code on GitHub</a></footer>
    </div>
  );
}
