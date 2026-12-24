import { useState } from "react";
import { api, messageOf, savedKey, saveKey, type Workspace } from "../api";
import { Link } from "../router";
import { useSession } from "../session";
import { Button, ConfirmButton, CopyButton, Field, Problem } from "../ui";

export function Settings() {
  const { workspace, update, leave } = useSession();
  const [name, setName] = useState(workspace.name);
  const [slug, setSlug] = useState(workspace.slug ?? "");
  const [shown, setShown] = useState(false);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [key, setKey] = useState(() => savedKey() ?? "");
  const [replaced, setReplaced] = useState(false);

  const save = async () => {
    setBusy(true);
    setProblem("");
    try { update(await api<Workspace>("PATCH", "/workspace", { name, slug: slug.trim() || null })); setSaved(true); } catch (error) { setProblem(messageOf(error)); }
    setBusy(false);
  };
  const replace = async () => {
    try {
      const made = await api<{ key: string }>("POST", "/workspace/key");
      saveKey(made.key);
      setKey(made.key);
      setReplaced(true);
      setProblem("");
    } catch (error) { setProblem(messageOf(error)); }
  };
  const remove = async () => {
    try { await api("DELETE", "/workspace"); leave(); } catch (error) { setProblem(messageOf(error)); }
  };
  return (
    <div className="page narrow">
      <h1>Workspace</h1>
      <section>
        <h2>Your key</h2>
        <p>This key is the only way back into the workspace, and it cannot be recovered. Save it in a password manager, and use it to open the workspace on another device or call the API.</p>
        <p className="mono key">{shown ? key : `${key.slice(0, 5)}${"•".repeat(24)}`}</p>
        <div className="row"><CopyButton text={key} label="Copy key" kind="main" /><Button aria-pressed={shown} onClick={() => setShown(!shown)}>{shown ? "Hide" : "Show"}</Button><ConfirmButton confirm="Stop the old key now" onConfirm={replace}>Replace key</ConfirmButton></div>
        <p role="status">{replaced ? "The old key no longer works. Copy the new one and save it." : <span className="hint">Replace the key if someone else has seen it.</span>}</p>
      </section>
      <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <h2>Status page</h2>
        <Field label="Workspace name">{(f) => <input id={f} required maxLength={60} value={name} onChange={(e) => { setName(e.target.value); setSaved(false); }} />}</Field>
        <Field label="Status page address" hint={workspace.slug ? <>Live at <Link href={`/status/${workspace.slug}`}>{location.host}/status/{workspace.slug}</Link></> : "Leave it empty to have no public page."}>{(f) => <input id={f} className="mono" autoCapitalize="none" spellCheck={false} placeholder="my-shop" value={slug} onChange={(e) => { setSlug(e.target.value.toLowerCase()); setSaved(false); }} />}</Field>
        <Problem>{problem}</Problem>
        <div className="row"><Button type="submit" kind="main" busy={busy}>Save</Button><span role="status">{saved && "Saved"}</span></div>
      </form>
      <section>
        <h2>Leave or delete</h2>
        <p>Workspaces that nobody opens for 30 days are deleted.</p>
        <div className="row"><ConfirmButton confirm="Leave. I saved my key" onConfirm={leave}>Leave on this device</ConfirmButton><ConfirmButton confirm="Delete everything" onConfirm={remove}>Delete workspace</ConfirmButton></div>
      </section>
    </div>
  );
}
