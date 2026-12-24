import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import type { Assertion, RequestSpec } from "./api";
import { clock, millis, pretty } from "./format";

export function Button({ kind = "plain", busy = false, children, className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: "main" | "plain" | "danger" | "quiet"; busy?: boolean }) {
  return (
    <button type="button" className={`button ${kind} ${className}`} disabled={busy || rest.disabled} aria-busy={busy} {...rest}>
      {children}
    </button>
  );
}

/** The older way to copy. It still works in browsers inside other apps, which often lack the clipboard API. */
function copyBySelecting(text: string): boolean {
  const box = document.createElement("textarea");
  box.value = text;
  box.readOnly = true;
  box.className = "copy-box";
  const focused = document.activeElement;
  document.body.append(box);
  box.select();
  box.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { /* Reported as not copied. */ }
  box.remove();
  if (focused instanceof HTMLElement) focused.focus();
  return ok;
}

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return copyBySelecting(text);
  }
}

export function CopyButton({ text, label = "Copy", kind }: { text: string; label?: string; kind?: "main" | "plain" | "quiet" }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  useEffect(() => {
    if (state !== "done") return;
    const timer = setTimeout(() => setState("idle"), 1600);
    return () => clearTimeout(timer);
  }, [state]);
  return (
    <>
      <Button kind={kind} onClick={() => void copy(text).then((ok) => setState(ok ? "done" : "failed"))}>
        <span aria-live="polite">{state === "done" ? "Copied" : label}</span>
      </Button>
      {state === "failed" && (
        <label className="copy-by-hand">
          This browser blocked copying. Copy the text from here:
          <textarea readOnly rows={2} className="mono" value={text} autoFocus onFocus={(e) => e.target.select()} />
        </label>
      )}
    </>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {hint && <p className="hint">{hint}</p>}
    </div>
  );
}

export function Check({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}{hint && <small>{hint}</small>}</span>
    </label>
  );
}

export function Problem({ children }: { children: ReactNode }) {
  return children ? <p className="problem" role="alert">{children}</p> : null;
}

/** Asks for a second press, so nothing is deleted by one slip. */
export function ConfirmButton({ children, confirm, onConfirm }: { children: ReactNode; confirm: string; onConfirm: () => void }) {
  const [armed, setArmed] = useState(false);
  return (
    <Button kind={armed ? "danger" : "quiet"} onBlur={() => setArmed(false)} onClick={() => { if (armed) onConfirm(); setArmed(!armed); }}>
      {armed ? confirm : children}
    </Button>
  );
}

const TOKEN = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/g;

/** Shows text, with JSON indented and coloured. */
export function Code({ text, empty = "Empty" }: { text: string; empty?: string }) {
  if (!text) return <p className="quiet">{empty}</p>;
  const shown = pretty(text);
  const parts: ReactNode[] = [];
  if (/^\s*[[{]/.test(shown) && shown.length < 60_000) {
    let last = 0;
    for (const match of shown.matchAll(TOKEN)) {
      parts.push(shown.slice(last, match.index));
      const [whole, string, colon] = match;
      if (string) {
        parts.push(<span key={match.index} className={colon ? "json-key" : "json-string"}>{string}</span>, colon ?? "");
      } else {
        parts.push(<span key={match.index} className="json-value">{whole}</span>);
      }
      last = match.index + whole.length;
    }
    parts.push(shown.slice(last));
  } else parts.push(shown);
  return <pre className="code" tabIndex={0}><code>{parts}</code></pre>;
}

export function Headers({ list }: { list: [string, string][] }) {
  if (!list.length) return <p className="quiet">No headers</p>;
  return (
    <dl className="headers">
      {list.map(([name, value], i) => <div key={i}><dt>{name}</dt><dd>{value}</dd></div>)}
    </dl>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange, label }: { tabs: { id: T; label: string }[]; value: T; onChange: (id: T) => void; label: string }) {
  return (
    <div className="tabs" role="group" aria-label={label}>
      {tabs.map((tab) => <button key={tab.id} type="button" aria-pressed={tab.id === value} onClick={() => onChange(tab.id)}>{tab.label}</button>)}
    </div>
  );
}

/** One bar per check over the last 24 hours. Taller is slower, red is failed. */
export function CheckStrip({ checks }: { checks: { at: number; ok: boolean; ms: number | null }[] }) {
  const [picked, setPicked] = useState<number | null>(null);
  const box = useRef<SVGSVGElement>(null);
  const [now] = useState(() => Date.now());
  const start = now - 86_400_000;
  const top = Math.max(200, ...checks.map((c) => c.ms ?? 0));
  const x = (at: number) => Math.min(99.4, Math.max(0, ((at - start) / 86_400_000) * 100));
  const chosen = picked === null ? checks.at(-1) : checks[picked];
  const pick = (clientX: number) => {
    const rect = box.current!.getBoundingClientRect();
    const at = ((clientX - rect.left) / rect.width) * 100;
    let best = 0;
    checks.forEach((check, i) => { if (Math.abs(x(check.at) - at) < Math.abs(x(checks[best]!.at) - at)) best = i; });
    setPicked(best);
  };
  if (!checks.length) return <p className="quiet strip-empty">No checks in the last 24 hours yet.</p>;
  const failed = checks.filter((c) => !c.ok).length;
  return (
    <div className="strip">
      <svg ref={box} viewBox="0 0 100 40" preserveAspectRatio="none" role="img"
        aria-label={`${checks.length} checks in 24 hours, ${failed} failed. Slowest answer ${top} ms.`}
        onPointerMove={(e) => pick(e.clientX)} onPointerDown={(e) => pick(e.clientX)} onPointerLeave={() => setPicked(null)}>
        {checks.map((check, i) => {
          const height = check.ok ? Math.max(3, ((check.ms ?? 0) / top) * 38) : 40;
          return <rect key={check.at} x={x(check.at)} y={40 - height} width={0.3} height={height} className={`${check.ok ? "ok" : "bad"} ${picked === i ? "picked" : ""}`} />;
        })}
      </svg>
      <p className="strip-note">
        <span>24 h ago</span>
        {chosen && <span>{clock(chosen.at)} · {chosen.ok ? millis(chosen.ms) : "failed"}</span>}
        <span>now</span>
      </p>
    </div>
  );
}

// ---- Request and check editors, shared by the tester and the monitors ----

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;

export interface Draft { method: RequestSpec["method"]; url: string; headers: string; body: string; assertions: Assertion[] }
export const emptyDraft: Draft = { method: "GET", url: "", headers: "", body: "", assertions: [{ type: "status", equals: 200 }] };

export function draftFrom(request: RequestSpec, assertions: Assertion[]): Draft {
  return { method: request.method, url: request.url, headers: request.headers.map(([n, v]) => `${n}: ${v}`).join("\n"), body: request.body ?? "", assertions };
}

/** Turns the form text into what the API expects. Throws when a header line cannot be read. */
export function requestFrom(draft: Draft): RequestSpec {
  const headers = draft.headers.split("\n").map((line) => line.trim()).filter(Boolean).map((line): [string, string] => {
    const colon = line.indexOf(":");
    if (colon < 1) throw new Error(`Write headers as Name: value. This line has no name: ${line}`);
    return [line.slice(0, colon).trim(), line.slice(colon + 1).trim()];
  });
  const sendsBody = draft.body !== "" && !["GET", "HEAD"].includes(draft.method);
  const url = /^[a-z][a-z0-9+.-]*:/i.test(draft.url.trim()) ? draft.url.trim() : `https://${draft.url.trim()}`;
  return { method: draft.method, url, headers, ...(sendsBody ? { body: draft.body } : {}) };
}

export function RequestFields({ draft, onChange }: { draft: Draft; onChange: (draft: Draft) => void }) {
  const set = (change: Partial<Draft>) => onChange({ ...draft, ...change });
  const hasBody = !["GET", "HEAD"].includes(draft.method);
  return (
    <>
      <div className="address">
        <Field label="Method">{(id) => (
          <select id={id} value={draft.method} onChange={(e) => set({ method: e.target.value as Draft["method"] })}>
            {METHODS.map((m) => <option key={m}>{m}</option>)}
          </select>
        )}</Field>
        <Field label="URL">{(id) => (
          <input id={id} type="text" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} required className="mono" placeholder="https://api.example.com/health" value={draft.url} onChange={(e) => set({ url: e.target.value })} />
        )}</Field>
      </div>
      <Field label="Headers" hint="One on each line, such as Accept: application/json">{(id) => (
        <textarea id={id} rows={2} className="mono" autoCapitalize="none" spellCheck={false} value={draft.headers} onChange={(e) => set({ headers: e.target.value })} />
      )}</Field>
      {hasBody && <Field label="Body">{(id) => (
        <textarea id={id} rows={5} className="mono" autoCapitalize="none" spellCheck={false} value={draft.body} onChange={(e) => set({ body: e.target.value })} />
      )}</Field>}
      <AssertionFields list={draft.assertions} onChange={(assertions) => set({ assertions })} />
    </>
  );
}

const NEW: Record<Assertion["type"], Assertion> = {
  status: { type: "status", equals: 200 },
  latency: { type: "latency", below: 1000 },
  json: { type: "json", path: "", equals: "" },
  header: { type: "header", name: "content-type", contains: "json" },
  body: { type: "body", contains: "" },
};
const KINDS: [Assertion["type"], string][] = [["status", "Status is"], ["latency", "Faster than (ms)"], ["json", "JSON value"], ["header", "Header contains"], ["body", "Body contains"]];

function AssertionFields({ list, onChange }: { list: Assertion[]; onChange: (list: Assertion[]) => void }) {
  const replace = (i: number, next: Assertion) => onChange(list.map((a, j) => (i === j ? next : a)));
  const text = (label: string, value: string, set: (v: string) => void, placeholder?: string) => (
    <input aria-label={label} className="mono" autoCapitalize="none" spellCheck={false} placeholder={placeholder ?? label} value={value} onChange={(e) => set(e.target.value)} />
  );
  const number = (label: string, value: number, set: (v: number) => void) => (
    <input aria-label={label} className="mono" type="number" inputMode="numeric" value={value || ""} onChange={(e) => set(Number(e.target.value))} />
  );
  return (
    <fieldset className="assertions">
      <legend>Checks</legend>
      {list.length === 0 && <p className="hint">With no checks, any 2xx or 3xx answer passes.</p>}
      {list.map((a, i) => (
        <div className="assertion" key={i}>
          <select aria-label="Kind of check" value={a.type} onChange={(e) => replace(i, NEW[e.target.value as Assertion["type"]])}>
            {KINDS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
          {a.type === "status" && number("Status code", a.equals, (equals) => replace(i, { ...a, equals }))}
          {a.type === "latency" && number("Milliseconds", a.below, (below) => replace(i, { ...a, below }))}
          {a.type === "body" && text("Text to find", a.contains, (contains) => replace(i, { ...a, contains }))}
          {a.type === "json" && <>{text("Path", a.path, (path) => replace(i, { ...a, path }), "data.items[0].id")}{text("Expected value", a.equals, (equals) => replace(i, { ...a, equals }))}</>}
          {a.type === "header" && <>{text("Header name", a.name, (name) => replace(i, { ...a, name }))}{text("Text to find", a.contains, (contains) => replace(i, { ...a, contains }))}</>}
          <Button kind="quiet" aria-label={`Remove check ${i + 1}`} onClick={() => onChange(list.filter((_, j) => j !== i))}>Remove</Button>
        </div>
      ))}
      {list.length < 10 && <Button onClick={() => onChange([...list, NEW.latency])}>Add a check</Button>}
    </fieldset>
  );
}
