import { useEffect, useState } from "react";
import { Code, CopyButton, Problem } from "../ui";

interface Operation { summary: string; description?: string; tags: string[]; security?: unknown[] }
interface Spec { paths: Record<string, Record<string, Operation>> }

function Snippet({ text }: { text: string }) {
  return <div className="snippet"><Code text={text} /><CopyButton text={text} /></div>;
}

export function Docs() {
  const [spec, setSpec] = useState<Spec | null>(null);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    fetch("/openapi.json").then((r) => r.json()).then((d) => setSpec(d as Spec), () => setProblem("The route list could not be loaded."));
  }, []);
  const groups = new Map<string, { method: string; path: string; op: Operation }[]>();
  for (const [path, methods] of Object.entries(spec?.paths ?? {})) {
    for (const [method, op] of Object.entries(methods)) {
      const tag = op.tags[0]!;
      groups.set(tag, [...(groups.get(tag) ?? []), { method: method.toUpperCase(), path, op }]);
    }
  }
  const origin = location.origin;
  return (
    <div className="page docs">
      <h1>Docs</h1>
      <section>
        <h2>Receive webhooks on localhost</h2>
        <p>Copy your key from the Workspace page and the endpoint's address from the Inbox. This needs Node 22 or newer.</p>
        <Snippet text={`export TAPWIRE_KEY=tw_your_key\nnpx github:Ga-lib/tapwire listen \\\n  ${origin}/h/your_endpoint \\\n  --to http://localhost:3000/webhooks`} />
        <p>Each request reaches your server with its original method, headers and body, so your own signature check still works.</p>
      </section>
      <section>
        <h2>Use the API</h2>
        <p>Send your workspace key as a Bearer token. Errors always look like <code>{'{"error":{"code","message"}}'}</code>.</p>
        <Snippet text={`curl ${origin}/api/v1/endpoints \\\n  -H "Authorization: Bearer $TAPWIRE_KEY"`} />
      </section>
      <section>
        <h2>Repeated events</h2>
        <p>Most senders deliver an event again when your server is slow or answers with an error, so the same order can arrive twice. Tapwire marks a request as a repeat when its event ID was seen before. It looks at <code>webhook-id</code>, <code>X-GitHub-Delivery</code>, <code>X-Shopify-Event-Id</code>, <code>X-Shopify-Webhook-Id</code>, <code>Idempotency-Key</code>, <code>X-Event-Id</code>, and the event ID in Stripe and Slack bodies.</p>
      </section>
      <section>
        <h2>Limits</h2>
        <dl className="limits">
          <div><dt>Endpoints</dt><dd>10 in a workspace, 120 requests a minute each</dd></div>
          <div><dt>Request body</dt><dd>256 KB</dd></div>
          <div><dt>Stored requests</dt><dd>The latest 200 for each endpoint, for up to 7 days</dd></div>
          <div><dt>Monitors</dt><dd>5 in a workspace, every 5 minutes at most</dd></div>
          <div><dt>Share links</dt><dd>Work for 7 days, or until you turn them off</dd></div>
          <div><dt>Forwarding</dt><dd>5 attempts, waiting 10 s, 1 min, 5 min and 30 min</dd></div>
        </dl>
      </section>
      <section>
        <h2>Routes</h2>
        <p>The full schema is in <a href="/openapi.json">openapi.json</a>. You can import it into Postman or generate a client from it.</p>
        <Problem>{problem}</Problem>
        {[...groups].map(([tag, routes]) => (
          <div key={tag}><h3>{tag}</h3><ul className="routes">{routes.map(({ method, path, op }) => (
            <li key={method + path}><p className="mono"><b>{method}</b> {path}</p><p>{op.summary}{!op.security && <span className="quiet"> (no key needed)</span>}</p>{op.description && <p className="hint">{op.description}</p>}</li>
          ))}</ul></div>
        ))}
      </section>
    </div>
  );
}
