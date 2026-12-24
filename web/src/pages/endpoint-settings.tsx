import { useEffect, useState } from "react";
import { api, messageOf, type EndpointDetail, type Provider } from "../api";
import { handlerCode } from "../handlers";
import { Button, Check, Code, ConfirmButton, CopyButton, Field, Problem, Tabs } from "../ui";

const PROVIDERS: [Provider, string, string][] = [
  ["none", "None", ""],
  ["github", "GitHub", "The secret you typed in the repository's webhook settings."],
  ["stripe", "Stripe", "The signing secret of the endpoint. It starts with whsec_."],
  ["shopify", "Shopify", "Your app's client secret."],
  ["slack", "Slack", "The signing secret under Basic Information in your Slack app."],
  ["standard", "Standard Webhooks", "Used by Svix, Clerk, Resend and others. It starts with whsec_."],
  ["hmac", "Plain HMAC-SHA256", "Tapwire expects the hex signature in an X-Signature header."],
];

export function EndpointSettings({ id, onSaved, onDelete }: { id: string; onSaved: (endpoint: EndpointDetail) => void; onDelete: () => void }) {
  const [form, setForm] = useState<EndpointDetail | null>(null);
  const [secret, setSecret] = useState("");
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [problem, setProblem] = useState("");
  const [language, setLanguage] = useState<"node" | "python">("node");

  useEffect(() => {
    let current = true;
    api<EndpointDetail>("GET", `/endpoints/${id}`).then((e) => { if (current) setForm(e); }, (e: unknown) => { if (current) setProblem(messageOf(e)); });
    return () => { current = false; };
  }, [id]);

  if (!form) return <div className="panel">{problem ? <Problem>{problem}</Problem> : <p className="quiet" role="status">Loading…</p>}</div>;
  const set = (change: Partial<EndpointDetail>) => { setForm({ ...form, ...change }); setState("idle"); };
  const reply = (change: Partial<EndpointDetail["reply"]>) => set({ reply: { ...form.reply, ...change } });

  const save = async () => {
    setState("saving");
    setProblem("");
    try {
      const saved = await api<EndpointDetail>("PATCH", `/endpoints/${id}`, {
        name: form.name, provider: form.provider, rejectInvalid: form.rejectInvalid, reply: form.reply,
        forwardUrl: form.forwardUrl?.trim() || null, ...(secret ? { secret } : {}),
      });
      setForm(saved);
      setSecret("");
      setState("saved");
      onSaved(saved);
    } catch (error) { setProblem(messageOf(error)); setState("idle"); }
  };
  const remove = async () => {
    try { await api("DELETE", `/endpoints/${id}`); onDelete(); } catch (error) { setProblem(messageOf(error)); }
  };
  const help = PROVIDERS.find(([p]) => p === form.provider)![2];

  return (
    <form className="panel settings" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <fieldset>
        <legend>Endpoint</legend>
        <Field label="Name">{(f) => <input id={f} required maxLength={60} value={form.name} onChange={(e) => set({ name: e.target.value })} />}</Field>
        <Field label="Forward to" hint="Optional. Failed sends are tried 5 times over about 36 minutes.">{(f) => <input id={f} className="mono" inputMode="url" autoCapitalize="none" spellCheck={false} placeholder="https://api.example.com/webhooks" value={form.forwardUrl ?? ""} onChange={(e) => set({ forwardUrl: e.target.value })} />}</Field>
      </fieldset>
      <fieldset>
        <legend>Signature</legend>
        <Field label="Sent by">{(f) => <select id={f} value={form.provider} onChange={(e) => set({ provider: e.target.value as Provider })}>{PROVIDERS.map(([p, label]) => <option key={p} value={p}>{label}</option>)}</select>}</Field>
        {form.provider !== "none" && <>
          <Field label="Signing secret" hint={help}>{(f) => <input id={f} className="mono" type="password" autoComplete="off" placeholder={form.hasSecret ? "Saved. Type to replace it." : "Paste the secret"} value={secret} onChange={(e) => { setSecret(e.target.value); setState("idle"); }} />}</Field>
          <Check label="Refuse requests that fail the check" hint="They are still recorded, and the sender gets 401." checked={form.rejectInvalid} onChange={(rejectInvalid) => set({ rejectInvalid })} />
        </>}
      </fieldset>
      <fieldset>
        <legend>Reply</legend>
        <div className="pair">
          <Field label="Status">{(f) => <input id={f} type="number" min={200} max={599} required value={form.reply.status || ""} onChange={(e) => reply({ status: Number(e.target.value) })} />}</Field>
          <Field label="Wait (ms)">{(f) => <input id={f} type="number" min={0} max={10000} required value={form.reply.delayMs} onChange={(e) => reply({ delayMs: Number(e.target.value) })} />}</Field>
        </div>
        <Field label="Type">{(f) => <select id={f} value={form.reply.contentType} onChange={(e) => reply({ contentType: e.target.value as EndpointDetail["reply"]["contentType"] })}><option>application/json</option><option>text/plain</option></select>}</Field>
        <Field label="Body">{(f) => <textarea id={f} rows={2} className="mono" spellCheck={false} maxLength={4000} value={form.reply.body} onChange={(e) => reply({ body: e.target.value })} />}</Field>
      </fieldset>
      {form.provider !== "none" && (
        <details>
          <summary>Code to check this signature in your own server</summary>
          <div className="row between">
            <Tabs label="Language" value={language} onChange={setLanguage} tabs={[{ id: "node", label: "Node.js" }, { id: "python", label: "Python" }]} />
            <CopyButton text={handlerCode(form.provider, language)} label="Copy code" />
          </div>
          <Code text={handlerCode(form.provider, language)} />
        </details>
      )}
      <Problem>{problem}</Problem>
      <div className="row between">
        <div className="row"><Button type="submit" kind="main" busy={state === "saving"}>{state === "saving" ? "Saving…" : "Save settings"}</Button><span role="status">{state === "saved" && "Saved"}</span></div>
        <ConfirmButton confirm="Delete endpoint and requests" onConfirm={remove}>Delete endpoint</ConfirmButton>
      </div>
    </form>
  );
}
