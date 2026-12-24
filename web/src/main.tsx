import "@fontsource-variable/archivo/wdth.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-600.css";
import "./styles.css";
import { lazy, StrictMode, Suspense, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { api, ApiFailure, messageOf, saveKey, savedKey, type Workspace } from "./api";
import { Home } from "./pages/home";
import { go, Link, usePath } from "./router";
import { SessionContext } from "./session";
import { Button, Problem } from "./ui";

// Each page is its own file, so the start page stays small.
const Docs = lazy(() => import("./pages/docs").then((m) => ({ default: m.Docs })));
const Inbox = lazy(() => import("./pages/inbox").then((m) => ({ default: m.Inbox })));
const Monitors = lazy(() => import("./pages/monitors").then((m) => ({ default: m.Monitors })));
const Settings = lazy(() => import("./pages/settings").then((m) => ({ default: m.Settings })));
const Shared = lazy(() => import("./pages/shared").then((m) => ({ default: m.Shared })));
const Status = lazy(() => import("./pages/status").then((m) => ({ default: m.Status })));
const Tester = lazy(() => import("./pages/tester").then((m) => ({ default: m.Tester })));

const NAV = [["/inbox", "Inbox"], ["/tester", "Tester"], ["/monitors", "Monitors"], ["/docs", "Docs"]] as const;
const TITLES: Record<string, string> = { inbox: "Inbox", tester: "Tester", monitors: "Monitors", docs: "Docs", settings: "Workspace", status: "Status", shared: "Shared request" };

export function Mark() {
  return <span className="mark"><svg viewBox="0 0 24 24" aria-hidden="true"><path className="wire" d="M0 11h24v2H0z" /><path className="tap" d="M10 3h4v18h-4z" /></svg>Tapwire</span>;
}

function App() {
  const path = usePath();
  const [, page = "", ...rest] = path.split("/").map(decodeURIComponent);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [state, setState] = useState<"checking" | "ready" | "out" | "offline">(() => (savedKey() ? "checking" : "out"));
  const [problem, setProblem] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    document.title = TITLES[page] ? `${TITLES[page]} · Tapwire` : "Tapwire: webhook inbox, API tester and uptime monitor";
  }, [page]);

  useEffect(() => {
    if (state !== "checking") return;
    let current = true;
    api<Workspace>("GET", "/workspace").then(
      (found) => { if (current) { setWorkspace(found); setState("ready"); } },
      (error: unknown) => {
        if (!current) return;
        if (error instanceof ApiFailure && error.status === 401) { saveKey(null); setState("out"); }
        else { setProblem(messageOf(error)); setState("offline"); }
      },
    );
    return () => { current = false; };
  }, [state, attempt]);

  const enter = (key: string, entered: Workspace, to = "/inbox") => { saveKey(key); setWorkspace(entered); setState("ready"); go(to); };
  const session = useMemo(() => workspace && {
    workspace, update: setWorkspace,
    leave: () => { saveKey(null); setWorkspace(null); setState("out"); go("/"); },
  }, [workspace]);

  if (page === "status" && rest[0]) return <Suspense><Status slug={rest[0]} /></Suspense>;

  const pages: Record<string, () => React.ReactNode> = {
    inbox: () => <Inbox endpointId={rest[0]} requestId={rest[1]} />,
    tester: () => <Tester />,
    monitors: () => <Monitors id={rest[0]} />,
    settings: () => <Settings />,
  };
  let content: React.ReactNode;
  if (page === "docs") content = <Docs />;
  else if (page === "shared" && rest[0]) content = <Shared id={rest[0]} />;
  else if (state === "checking") content = <p className="quiet page" role="status">Opening your workspace…</p>;
  else if (state === "offline") content = <div className="page"><Problem>{problem}</Problem><Button onClick={() => { setState("checking"); setAttempt(attempt + 1); }}>Try again</Button></div>;
  else if (page && !pages[page]) content = <div className="page"><h1>Page not found</h1><p><Link href="/">Go to the start page</Link></p></div>;
  else if (state === "ready" && session && pages[page]) content = <SessionContext value={session}>{pages[page]!()}</SessionContext>;
  else content = <Home signedIn={state === "ready"} onEnter={enter} />;

  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <header className="top">
        <Link href="/" aria-label="Tapwire start page"><Mark /></Link>
        <nav aria-label="Main">
          {NAV.map(([href, label]) => <Link key={href} href={href} aria-current={path.startsWith(href) ? "page" : undefined}>{label}</Link>)}
        </nav>
        {state === "ready" && <Link className="workspace-link" href="/settings" aria-current={page === "settings" ? "page" : undefined}>Workspace</Link>}
      </header>
      <main id="main"><Suspense fallback={<p className="quiet page" role="status">Loading…</p>}>{content}</Suspense></main>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
