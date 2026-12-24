#!/usr/bin/env node
// Brings live webhooks to a server on this machine. No dependencies.
import { parseArgs } from "node:util";

const HELP = `Usage: tapwire listen <endpoint URL> --to <local URL> [--key <workspace key>]

  tapwire listen https://tapwire.pages.dev/h/abc --to http://localhost:3000/webhooks

The key can also come from the TAPWIRE_KEY environment variable, which keeps it
out of your shell history.`;

const SKIP = /^(host|connection|content-length|transfer-encoding|keep-alive|upgrade|te|trailer|expect|accept-encoding)$/i;

function fail(message) {
  console.error(message);
  process.exit(1);
}

let args;
try {
  args = parseArgs({ allowPositionals: true, options: { to: { type: "string" }, key: { type: "string" }, help: { type: "boolean", short: "h" } } });
} catch (error) {
  fail(`${error.message}\n\n${HELP}`);
}
const [command, address] = args.positionals;
if (args.values.help || !command) {
  console.log(HELP);
  process.exit(0);
}
if (command !== "listen" || !address || !args.values.to) fail(HELP);

const key = args.values.key ?? process.env.TAPWIRE_KEY;
if (!key) fail("Set TAPWIRE_KEY to your workspace key. You can copy it from the Workspace page.");
if (!URL.canParse(address) || !URL.canParse(args.values.to)) fail("Both addresses must be complete URLs, such as http://localhost:3000/webhooks");
const source = new URL(address);
const target = new URL(args.values.to);
const id = source.pathname.match(/^\/h\/([a-z2-9]{20})/)?.[1];
if (!id) fail("That is not an endpoint URL. Copy it from the Inbox. It looks like https://tapwire.pages.dev/h/…");
const base = `${source.origin}/api/v1/endpoints/${id}`;

async function api(path, init = {}) {
  const response = await fetch(base + path, { ...init, headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) });
  const data = await response.json();
  if (response.ok) return data;
  const error = new Error(data.error?.message ?? `Tapwire answered ${response.status}`);
  error.permanent = response.status === 401 || response.status === 404;
  throw error;
}

let lastSeq = 0;

async function deliver(summary) {
  const request = await api(`/requests/${summary.id}`);
  const url = new URL(target);
  if (request.path !== "/") url.pathname = url.pathname.replace(/\/$/, "") + request.path;
  if (request.query) url.search = request.query;
  const label = `${new Date(request.at).toLocaleTimeString()}  ${request.method.padEnd(6)} ${request.path}`;
  const started = Date.now();
  try {
    const bodyless = request.method === "GET" || request.method === "HEAD";
    const response = await fetch(url, {
      method: request.method,
      headers: request.headers.filter(([name]) => !SKIP.test(name)),
      body: bodyless ? undefined : Buffer.from(request.body, request.encoding === "base64" ? "base64" : "utf8"),
      redirect: "manual",
      signal: AbortSignal.timeout(30_000),
    });
    await response.arrayBuffer();
    console.log(`${label}  ${response.status} in ${Date.now() - started} ms`);
  } catch (error) {
    console.error(`${label}  no answer from ${target.origin} (${error.cause?.code ?? error.message})`);
  }
}

// One at a time, in the order they arrived.
let queue = Promise.resolve();
function enqueue(summary) {
  if (summary.seq <= lastSeq) return;
  lastSeq = summary.seq;
  queue = queue.then(() => deliver(summary)).catch((error) => console.error(`Request ${summary.id} was skipped: ${error.message}`));
}

/** Requests that came in while the connection was down. */
async function catchUp() {
  const missed = [];
  let before;
  do {
    const page = await api(`/requests?limit=100${before ? `&before=${before}` : ""}`);
    missed.push(...page.requests.filter((r) => r.seq > lastSeq));
    before = page.requests.at(-1)?.seq > lastSeq ? page.next : null;
  } while (before);
  missed.reverse().forEach(enqueue);
}

let failures = 0;
function retry(reason) {
  const wait = Math.min(30, 2 ** failures++);
  console.error(`${reason} Trying again in ${wait} s.`);
  setTimeout(connect, wait * 1000);
}

async function connect() {
  try {
    const { ticket } = await api("/ticket", { method: "POST" });
    const socket = new WebSocket(`${base.replace(/^http/, "ws")}/live?ticket=${ticket}`);
    let ping;
    socket.addEventListener("open", async () => {
      ping = setInterval(() => socket.send("ping"), 30_000);
      if (failures) await catchUp().catch((error) => console.error(error.message));
      failures = 0;
      console.log(`Listening. Requests to ${source.origin}/h/${id} go to ${target.href}`);
    });
    socket.addEventListener("message", ({ data }) => {
      if (data === "pong") return;
      const message = JSON.parse(data);
      if (message.type === "request") enqueue(message.request);
    });
    socket.addEventListener("close", () => {
      clearInterval(ping);
      retry("The connection closed.");
    });
  } catch (error) {
    if (error.permanent) fail(error.message);
    retry(error.message);
  }
}

try {
  // Start after what is already stored, so old requests are not sent again.
  lastSeq = (await api("/requests?limit=1")).requests[0]?.seq ?? 0;
} catch (error) {
  fail(error.message);
}
await connect();
