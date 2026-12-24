import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import type { Context, MiddlewareHandler } from "hono";
import { cors } from "hono/cors";
import { etag } from "hono/etag";
import { HTTPException } from "hono/http-exception";
import { evaluate } from "../core/assertions";
import { blockedReason } from "../core/guard";
import { send, type HeaderPair } from "../core/http";
import { runMonitor, type MonitorRow } from "../core/monitor";
import { sign } from "../core/signature";
import { deleteWorkspace } from "../core/workspace";
import type { Bucket } from "../engine";
import type { EndpointConfig } from "../engine/endpoint";
import type { AppEnv, HonoEnv, WorkspaceRow } from "./env";
import { ApiError, notFound } from "./errors";
import { hashKey, newKey, randomId } from "./ids";
import { ingest } from "./ingest";
import { sampleFor } from "./samples";
import * as S from "./schemas";
import { summarize, type CheckRow } from "./stats";

declare const BUILD_VERSION: string | undefined;

export const LIMITS = { endpoints: 10, monitors: 5, monitorsOverall: 50 };
const DAY = 86_400_000;
const STATUS_CACHE_SECONDS = 60;

export const app = new OpenAPIHono<HonoEnv>({
  defaultHook: (result) => {
    if (result.success) return;
    const issue = result.error.issues[0]!;
    throw new ApiError(422, "invalid_input", issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message);
  },
});

app.onError((error, c) => {
  if (error instanceof HTTPException) {
    const code = error instanceof ApiError ? error.code : "bad_request";
    return c.json({ error: { code, message: error.message || "The request could not be read." } }, error.status);
  }
  console.error(JSON.stringify({ event: "unhandled", path: c.req.path, error: String(error) }));
  return c.json({ error: { code: "internal", message: "Something went wrong on our side. Try again." } }, 500);
});
app.notFound((c) => c.json({ error: { code: "not_found", message: "There is no such route. See /docs." } }, 404));

// ---- Webhook URLs ----------------------------------------------------------

app.all("/h/:id", ingest);
app.all("/h/:id/*", ingest);

// ---- API -------------------------------------------------------------------

const clientIp = (c: Context) => c.req.header("cf-connecting-ip") ?? "local";

const limit = (bucket: Bucket): MiddlewareHandler<HonoEnv> => async (c, next) => {
  if (!(await c.env.ENGINE.allow(bucket, clientIp(c)))) {
    c.header("Retry-After", "60");
    throw new ApiError(429, "rate_limited", "Too many requests. Wait a minute and try again.");
  }
  await next();
};

const signedIn: MiddlewareHandler<HonoEnv> = async (c, next) => {
  const key = c.req.header("authorization")?.match(/^Bearer (tw_[\w-]{32})$/)?.[1];
  if (!key) throw new ApiError(401, "no_key", "Send your workspace key as a Bearer token.");
  const workspace = await c.env.DB.prepare("SELECT id, name, slug, created_at, last_seen_at FROM workspaces WHERE key_hash = ?")
    .bind(await hashKey(key)).first<WorkspaceRow>();
  if (!workspace) throw new ApiError(401, "bad_key", "This workspace key does not exist.");
  const now = Date.now();
  if (now - workspace.last_seen_at > DAY) {
    c.executionCtx.waitUntil(c.env.DB.prepare("UPDATE workspaces SET last_seen_at = ? WHERE id = ?").bind(now, workspace.id).run());
  }
  c.set("workspace", workspace);
  await next();
};

// The key travels in a header and never in a cookie, so other sites cannot act for a visitor.
app.use("/api/*", cors({ origin: "*", allowHeaders: ["Authorization", "Content-Type"], exposeHeaders: ["ETag", "X-Cache", "Retry-After"] }));
app.use("/api/*", async (c, next) => {
  await next();
  if (!c.res.headers.has("cache-control") && c.res.status !== 101) c.header("Cache-Control", "no-store");
});

const json = <T extends z.ZodType>(schema: T) => ({ content: { "application/json": { schema } } });
const ok = <T extends z.ZodType>(schema: T, description: string) => ({ 200: { ...json(schema), description } });
const created = <T extends z.ZodType>(schema: T, description: string) => ({ 201: { ...json(schema), description } });
const gone = { 204: { description: "Done" } };
const fails = { default: { ...json(S.ErrorBody), description: "Error" } };
const body = <T extends z.ZodType>(schema: T) => ({ ...json(schema), required: true });
const idParam = z.object({ id: z.string().max(40) });
const requestParams = idParam.extend({ rid: z.string().max(40) });
const secured = [{ key: [] }];

app.openAPIRegistry.registerComponent("securitySchemes", "key", { type: "http", scheme: "bearer", description: "Your workspace key" });

// Workspaces

app.openapi(createRoute({
  method: "post", path: "/api/v1/workspaces", tags: ["Workspace"], summary: "Create a workspace",
  description: "The key is shown once. Only its SHA-256 hash is stored.",
  middleware: [limit("signup")],
  responses: { ...created(z.object({ key: z.string(), workspace: S.Workspace }), "The new workspace and its key"), ...fails },
}), async (c) => {
  const key = newKey();
  const now = Date.now();
  const workspace = { id: randomId(), name: "My workspace", slug: null, createdAt: now };
  await c.env.DB.prepare("INSERT INTO workspaces (id, key_hash, name, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)")
    .bind(workspace.id, await hashKey(key), workspace.name, now, now).run();
  return c.json({ key, workspace }, 201);
});

const guarded = [limit("api"), signedIn];
const workspaceView = (w: WorkspaceRow) => ({ id: w.id, name: w.name, slug: w.slug, createdAt: w.created_at });

app.openapi(createRoute({
  method: "get", path: "/api/v1/workspace", tags: ["Workspace"], summary: "Read your workspace", security: secured,
  middleware: guarded, responses: { ...ok(S.Workspace, "The workspace"), ...fails },
}), (c) => c.json(workspaceView(c.var.workspace), 200));

app.openapi(createRoute({
  method: "patch", path: "/api/v1/workspace", tags: ["Workspace"], summary: "Rename it or set the status page address", security: secured,
  middleware: guarded, request: { body: body(S.WorkspaceChange) }, responses: { ...ok(S.Workspace, "The workspace"), ...fails },
}), async (c) => {
  const change = c.req.valid("json");
  const current = c.var.workspace;
  const next = { ...current, name: change.name ?? current.name, slug: change.slug === undefined ? current.slug : change.slug };
  try {
    await c.env.DB.prepare("UPDATE workspaces SET name = ?, slug = ? WHERE id = ?").bind(next.name, next.slug, current.id).run();
  } catch (error) {
    if (String(error).includes("UNIQUE")) throw new ApiError(409, "slug_taken", "That address is taken. Choose another one.");
    throw error;
  }
  return c.json(workspaceView(next), 200);
});

app.openapi(createRoute({
  method: "delete", path: "/api/v1/workspace", tags: ["Workspace"], summary: "Delete the workspace and everything in it", security: secured,
  middleware: guarded, responses: { ...gone, ...fails },
}), async (c) => {
  await deleteWorkspace(c.env, c.var.workspace.id);
  return c.body(null, 204);
});

app.openapi(createRoute({
  method: "post", path: "/api/v1/workspace/key", tags: ["Workspace"], summary: "Replace the workspace key", security: secured,
  description: "The old key stops working at once.",
  middleware: guarded, responses: { ...created(z.object({ key: z.string() }), "The new key"), ...fails },
}), async (c) => {
  const key = newKey();
  await c.env.DB.prepare("UPDATE workspaces SET key_hash = ? WHERE id = ?").bind(await hashKey(key), c.var.workspace.id).run();
  return c.json({ key }, 201);
});

// Endpoints

interface EndpointRow { id: string; name: string; created_at: number }
const endpointView = (c: Context, row: EndpointRow) => ({
  id: row.id, name: row.name, url: `${new URL(c.req.url).origin}/h/${row.id}`, createdAt: row.created_at,
});

async function ownEndpoint(c: Context<HonoEnv>, id: string) {
  const row = await c.env.DB.prepare("SELECT id, name, created_at FROM endpoints WHERE id = ? AND workspace_id = ?")
    .bind(id, c.var.workspace.id).first<EndpointRow>();
  if (!row) throw notFound("This endpoint");
  return { row, room: c.env.ENDPOINTS.getByName(id) };
}

function requireCallable(env: AppEnv, url: string | null | undefined) {
  const reason = url ? blockedReason(url, env.APP_HOST) : null;
  if (reason) throw new ApiError(422, "blocked_url", reason);
}

/** Drops keys that were not sent, so they cannot overwrite saved settings. */
function settingsFrom(input: z.infer<typeof S.EndpointChange>): Partial<EndpointConfig> {
  const { name: _name, ...settings } = input;
  return Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined));
}

app.openapi(createRoute({
  method: "get", path: "/api/v1/endpoints", tags: ["Endpoints"], summary: "List endpoints", security: secured,
  middleware: guarded, responses: { ...ok(z.object({ endpoints: z.array(S.Endpoint) }), "Your endpoints"), ...fails },
}), async (c) => {
  const { results } = await c.env.DB.prepare("SELECT id, name, created_at FROM endpoints WHERE workspace_id = ? ORDER BY created_at")
    .bind(c.var.workspace.id).all<EndpointRow>();
  return c.json({ endpoints: results.map((row) => endpointView(c, row)) }, 200);
});

app.openapi(createRoute({
  method: "post", path: "/api/v1/endpoints", tags: ["Endpoints"], summary: "Create a webhook URL", security: secured,
  middleware: guarded, request: { body: body(S.EndpointCreate) }, responses: { ...created(S.EndpointDetail, "The endpoint"), ...fails },
}), async (c) => {
  const input = c.req.valid("json");
  requireCallable(c.env, input.forwardUrl);
  const row = { id: randomId(), name: input.name, created_at: Date.now() };
  // Counting and inserting in one statement keeps two quick clicks from passing the limit.
  const { meta } = await c.env.DB.prepare(
    `INSERT INTO endpoints (id, workspace_id, name, created_at)
     SELECT ?1, ?2, ?3, ?4 WHERE (SELECT COUNT(*) FROM endpoints WHERE workspace_id = ?2) < ?5`,
  ).bind(row.id, c.var.workspace.id, row.name, row.created_at, LIMITS.endpoints).run();
  if (!meta.changes) throw new ApiError(409, "limit_reached", `A workspace can have ${LIMITS.endpoints} endpoints. Delete one first.`);
  const config = await c.env.ENDPOINTS.getByName(row.id).configure(settingsFrom(input));
  return c.json({ ...endpointView(c, row), ...config }, 201);
});

app.openapi(createRoute({
  method: "get", path: "/api/v1/endpoints/{id}", tags: ["Endpoints"], summary: "Read an endpoint", security: secured,
  middleware: guarded, request: { params: idParam }, responses: { ...ok(S.EndpointDetail, "The endpoint"), ...fails },
}), async (c) => {
  const { row, room } = await ownEndpoint(c, c.req.valid("param").id);
  const config = (await room.settings()) ?? (await room.configure({}));
  return c.json({ ...endpointView(c, row), ...config }, 200);
});

app.openapi(createRoute({
  method: "patch", path: "/api/v1/endpoints/{id}", tags: ["Endpoints"], summary: "Change an endpoint", security: secured,
  middleware: guarded, request: { params: idParam, body: body(S.EndpointChange) }, responses: { ...ok(S.EndpointDetail, "The endpoint"), ...fails },
}), async (c) => {
  const { row, room } = await ownEndpoint(c, c.req.valid("param").id);
  const input = c.req.valid("json");
  requireCallable(c.env, input.forwardUrl);
  if (input.name && input.name !== row.name) {
    await c.env.DB.prepare("UPDATE endpoints SET name = ? WHERE id = ?").bind(input.name, row.id).run();
    row.name = input.name;
  }
  return c.json({ ...endpointView(c, row), ...(await room.configure(settingsFrom(input))) }, 200);
});

app.openapi(createRoute({
  method: "delete", path: "/api/v1/endpoints/{id}", tags: ["Endpoints"], summary: "Delete an endpoint and its requests", security: secured,
  middleware: guarded, request: { params: idParam }, responses: { ...gone, ...fails },
}), async (c) => {
  const { row, room } = await ownEndpoint(c, c.req.valid("param").id);
  await room.destroy();
  await c.env.DB.prepare("DELETE FROM endpoints WHERE id = ?").bind(row.id).run();
  return c.body(null, 204);
});

app.openapi(createRoute({
  method: "post", path: "/api/v1/endpoints/{id}/sample", tags: ["Endpoints"], summary: "Send a signed sample event to the endpoint", security: secured,
  middleware: guarded, request: { params: idParam }, responses: { ...created(z.object({ id: z.string() }), "The captured sample"), ...fails },
}), async (c) => {
  const { room } = await ownEndpoint(c, c.req.valid("param").id);
  const signing = await room.signing();
  if (!signing) throw notFound("This endpoint");
  const sample = sampleFor(signing.provider);
  const signature = signing.secret ? await sign(signing.provider, signing.secret, sample.body) : [];
  const result = await room.capture({
    method: "POST", path: "/", query: "", headers: [...sample.headers, ...signature], body: new TextEncoder().encode(sample.body),
  });
  if (result.outcome === "limited") throw new ApiError(429, "rate_limited", "This endpoint is receiving too many requests. Wait a minute.");
  if (result.outcome === "unknown") throw notFound("This endpoint");
  return c.json({ id: result.id }, 201);
});

app.openapi(createRoute({
  method: "post", path: "/api/v1/endpoints/{id}/ticket", tags: ["Endpoints"], summary: "Get a one-time ticket for the live stream", security: secured,
  description: "Open a WebSocket to /api/v1/endpoints/{id}/live?ticket=… within 60 seconds.",
  middleware: guarded, request: { params: idParam }, responses: { ...created(z.object({ ticket: z.string() }), "The ticket"), ...fails },
}), async (c) => {
  const { room } = await ownEndpoint(c, c.req.valid("param").id);
  return c.json({ ticket: await room.ticket() }, 201);
});

app.get("/api/v1/endpoints/:id/live", async (c) => {
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket") throw new ApiError(400, "websocket_only", "Open this address as a WebSocket.");
  // The ticket is checked inside the endpoint, so this needs no database read.
  return c.env.ENDPOINTS.getByName(c.req.param("id")).fetch(c.req.raw);
});

// Captured requests

app.openapi(createRoute({
  method: "get", path: "/api/v1/endpoints/{id}/requests", tags: ["Requests"], summary: "Search captured requests", security: secured,
  middleware: guarded, request: { params: idParam, query: S.CapturedQuery }, responses: { ...ok(S.CapturedPage, "Newest first"), ...fails },
}), async (c) => {
  const { room } = await ownEndpoint(c, c.req.valid("param").id);
  const query = Object.fromEntries(Object.entries(c.req.valid("query")).filter(([, v]) => v !== undefined && v !== ""));
  return c.json(await room.list(query as Parameters<typeof room.list>[0]), 200);
});

app.openapi(createRoute({
  method: "delete", path: "/api/v1/endpoints/{id}/requests", tags: ["Requests"], summary: "Clear the inbox", security: secured,
  middleware: guarded, request: { params: idParam }, responses: { ...gone, ...fails },
}), async (c) => {
  const { room } = await ownEndpoint(c, c.req.valid("param").id);
  await room.clear();
  return c.body(null, 204);
});

app.openapi(createRoute({
  method: "get", path: "/api/v1/endpoints/{id}/requests/{rid}", tags: ["Requests"], summary: "Read one request with its deliveries", security: secured,
  middleware: guarded, request: { params: requestParams }, responses: { ...ok(S.CapturedDetail, "The request"), ...fails },
}), async (c) => {
  const { id, rid } = c.req.valid("param");
  const { room } = await ownEndpoint(c, id);
  const request = await room.read(rid);
  if (!request) throw notFound("This request");
  return c.json({ ...request, headers: request.headers as HeaderPair[] }, 200);
});

app.openapi(createRoute({
  method: "post", path: "/api/v1/endpoints/{id}/requests/{rid}/replay", tags: ["Requests"], summary: "Send a captured request to another URL", security: secured,
  middleware: [limit("send"), signedIn], request: { params: requestParams, body: body(S.ReplayBody) },
  responses: { ...created(S.DeliveryBody, "The delivery"), ...fails },
}), async (c) => {
  const { id, rid } = c.req.valid("param");
  const { url } = c.req.valid("json");
  requireCallable(c.env, url);
  const { room } = await ownEndpoint(c, id);
  const result = await room.replay(rid, url);
  if (!result) throw notFound("This request");
  return c.json(result, 201);
});

// Share links

const SHARE_DAYS = 7;
const SECRET_NAME = /auth|cookie|token|secret|signature|hmac|api-?key|password/i;

app.openapi(createRoute({
  method: "post", path: "/api/v1/endpoints/{id}/requests/{rid}/share", tags: ["Requests"], summary: "Make a public link to one request", security: secured,
  description: `The link works for ${SHARE_DAYS} days. Headers and query values that look secret are hidden. The body is shown as it is. Sharing again renews the same link.`,
  middleware: guarded, request: { params: requestParams }, responses: { ...created(S.ShareLink, "The link"), ...fails },
}), async (c) => {
  const { id, rid } = c.req.valid("param");
  const { room } = await ownEndpoint(c, id);
  if (!(await room.read(rid))) throw notFound("This request");
  const now = Date.now();
  const [, saved] = await c.env.DB.batch<{ id: string }>([
    c.env.DB.prepare("DELETE FROM shares WHERE endpoint_id = ? AND expires_at < ?").bind(id, now),
    c.env.DB.prepare(
      `INSERT INTO shares (id, endpoint_id, request_id, expires_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (endpoint_id, request_id) DO UPDATE SET expires_at = excluded.expires_at RETURNING id`,
    ).bind(randomId(24), id, rid, now + SHARE_DAYS * DAY),
  ]);
  return c.json({ url: `${new URL(c.req.url).origin}/shared/${saved!.results[0]!.id}`, expiresAt: now + SHARE_DAYS * DAY }, 201);
});

app.openapi(createRoute({
  method: "delete", path: "/api/v1/endpoints/{id}/requests/{rid}/share", tags: ["Requests"], summary: "Turn off the public link", security: secured,
  middleware: guarded, request: { params: requestParams }, responses: { ...gone, ...fails },
}), async (c) => {
  const { id, rid } = c.req.valid("param");
  await ownEndpoint(c, id);
  await c.env.DB.prepare("DELETE FROM shares WHERE endpoint_id = ? AND request_id = ?").bind(id, rid).run();
  return c.body(null, 204);
});

app.openapi(createRoute({
  method: "get", path: "/api/v1/shared/{share}", tags: ["Requests"], summary: "Read a shared request",
  middleware: [limit("api")], request: { params: z.object({ share: z.string().max(40) }) }, responses: { ...ok(S.Shared, "The request"), ...fails },
}), async (c) => {
  const share = await c.env.DB.prepare("SELECT endpoint_id, request_id, expires_at FROM shares WHERE id = ? AND expires_at > ?")
    .bind(c.req.valid("param").share, Date.now()).first<{ endpoint_id: string; request_id: string; expires_at: number }>();
  const request = share && (await c.env.ENDPOINTS.getByName(share.endpoint_id).read(share.request_id));
  if (!share || !request) throw new ApiError(404, "not_found", "This link has expired or was turned off.");
  const { deliveries: _deliveries, seq: _seq, repeatOf: _repeatOf, ...rest } = request;
  const headers = (request.headers as HeaderPair[]).map(([name, value]): HeaderPair => [name, SECRET_NAME.test(name) ? "(hidden)" : value]);
  const params = new URLSearchParams(request.query);
  for (const name of new Set(params.keys())) if (SECRET_NAME.test(name)) params.set(name, "(hidden)");
  const query = params.size ? `?${params}` : "";
  return c.json({ ...rest, headers, query, expiresAt: share.expires_at }, 200);
});

// API tester

app.openapi(createRoute({
  method: "post", path: "/api/v1/send", tags: ["Tester"], summary: "Send a request and check the answer", security: secured,
  middleware: [limit("send"), signedIn], request: { body: body(S.SendBody) }, responses: { ...ok(S.SendResult, "The answer"), ...fails },
}), async (c) => {
  const { request, assertions } = c.req.valid("json");
  requireCallable(c.env, request.url);
  const answer = await send(request, c.env.APP_HOST);
  const results = evaluate(assertions, answer);
  return c.json({ ...answer, results, passed: results.every((r) => r.ok) }, 200);
});

// Monitors

const checkView = (row: CheckRow) => ({ at: row.at, ok: row.ok === 1, status: row.status, ms: row.ms, reason: row.reason });

function monitorView(row: MonitorRow, checks: CheckRow[]) {
  return {
    id: row.id, name: row.name, state: row.state,
    request: JSON.parse(row.request) as z.infer<typeof S.RequestSpecBody>,
    assertions: JSON.parse(row.assertions) as z.infer<typeof S.AssertionBody>[],
    intervalMinutes: row.interval_minutes, alertUrl: row.alert_url, public: row.is_public === 1,
    stats: summarize(checks), recent: checks.map(checkView),
  };
}

/** One indexed query per monitor, sent to the database as a single batch. */
async function checksFor(db: D1Database, ids: string[], since: number): Promise<CheckRow[][]> {
  if (!ids.length) return [];
  const query = db.prepare("SELECT * FROM checks WHERE monitor_id = ? AND at >= ? ORDER BY at");
  const results = await db.batch<CheckRow>(ids.map((id) => query.bind(id, since)));
  return results.map((r) => r.results);
}

async function ownMonitor(c: Context<HonoEnv>, id: string) {
  const row = await c.env.DB.prepare("SELECT * FROM monitors WHERE id = ? AND workspace_id = ?").bind(id, c.var.workspace.id).first<MonitorRow>();
  if (!row) throw notFound("This monitor");
  return row;
}

async function monitorDetail(c: Context<HonoEnv>, row: MonitorRow) {
  const now = Date.now();
  const [[week = []], incidents] = await Promise.all([
    checksFor(c.env.DB, [row.id], now - 7 * DAY),
    c.env.DB.prepare("SELECT started_at, ended_at, reason FROM incidents WHERE monitor_id = ? ORDER BY started_at DESC LIMIT 20")
      .bind(row.id).all<{ started_at: number; ended_at: number | null; reason: string }>(),
  ]);
  return {
    ...monitorView(row, week.filter((check) => check.at >= now - DAY)),
    week: summarize(week),
    incidents: incidents.results.map((i) => ({ startedAt: i.started_at, endedAt: i.ended_at, reason: i.reason })),
  };
}

app.use("/api/v1/monitors", async (c, next) => {
  await next();
  // Lets the browser revalidate its copy: unchanged lists come back as an empty 304.
  if (c.req.method === "GET" && c.res.ok) c.header("Cache-Control", "private, no-cache");
});
app.use("/api/v1/monitors", etag());

app.openapi(createRoute({
  method: "get", path: "/api/v1/monitors", tags: ["Monitors"], summary: "List monitors with 24-hour figures", security: secured,
  middleware: guarded, responses: { ...ok(z.object({ monitors: z.array(S.Monitor) }), "Your monitors"), ...fails },
}), async (c) => {
  const { results } = await c.env.DB.prepare("SELECT * FROM monitors WHERE workspace_id = ? ORDER BY created_at").bind(c.var.workspace.id).all<MonitorRow>();
  const checks = await checksFor(c.env.DB, results.map((m) => m.id), Date.now() - DAY);
  return c.json({ monitors: results.map((row, i) => monitorView(row, checks[i] ?? [])) }, 200);
});

app.openapi(createRoute({
  method: "post", path: "/api/v1/monitors", tags: ["Monitors"], summary: "Create a monitor", security: secured,
  description: "The first check runs at once.",
  middleware: [limit("send"), signedIn], request: { body: body(S.MonitorInput) }, responses: { ...created(S.MonitorDetail, "The monitor"), ...fails },
}), async (c) => {
  const input = c.req.valid("json");
  requireCallable(c.env, input.request.url);
  requireCallable(c.env, input.alertUrl);
  const now = Date.now();
  const row = await c.env.DB.prepare(
    `INSERT INTO monitors (id, workspace_id, name, request, assertions, interval_minutes, alert_url, is_public, next_run_at, created_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10
     WHERE (SELECT COUNT(*) FROM monitors WHERE workspace_id = ?2) < ?11 AND (SELECT COUNT(*) FROM monitors) < ?12 RETURNING *`,
  ).bind(
    randomId(), c.var.workspace.id, input.name, JSON.stringify(input.request), JSON.stringify(input.assertions), input.intervalMinutes,
    input.alertUrl, input.public ? 1 : 0, now + input.intervalMinutes * 60_000, now, LIMITS.monitors, LIMITS.monitorsOverall,
  ).first<MonitorRow>();
  if (!row) {
    throw new ApiError(409, "limit_reached", `No room for another monitor. A workspace can have ${LIMITS.monitors}, and this free server can run ${LIMITS.monitorsOverall} in total.`);
  }
  await runMonitor(c.env.DB, row, c.env.APP_HOST);
  return c.json(await monitorDetail(c, await ownMonitor(c, row.id)), 201);
});

app.openapi(createRoute({
  method: "get", path: "/api/v1/monitors/{id}", tags: ["Monitors"], summary: "Read a monitor with 7-day figures and incidents", security: secured,
  middleware: guarded, request: { params: idParam }, responses: { ...ok(S.MonitorDetail, "The monitor"), ...fails },
}), async (c) => c.json(await monitorDetail(c, await ownMonitor(c, c.req.valid("param").id)), 200));

app.openapi(createRoute({
  method: "put", path: "/api/v1/monitors/{id}", tags: ["Monitors"], summary: "Replace a monitor's settings", security: secured,
  middleware: guarded, request: { params: idParam, body: body(S.MonitorInput) }, responses: { ...ok(S.MonitorDetail, "The monitor"), ...fails },
}), async (c) => {
  const input = c.req.valid("json");
  requireCallable(c.env, input.request.url);
  requireCallable(c.env, input.alertUrl);
  const { id } = await ownMonitor(c, c.req.valid("param").id);
  await c.env.DB.prepare(
    "UPDATE monitors SET name = ?, request = ?, assertions = ?, interval_minutes = ?, alert_url = ?, is_public = ?, next_run_at = ? WHERE id = ?",
  ).bind(
    input.name, JSON.stringify(input.request), JSON.stringify(input.assertions), input.intervalMinutes, input.alertUrl,
    input.public ? 1 : 0, Date.now() + input.intervalMinutes * 60_000, id,
  ).run();
  return c.json(await monitorDetail(c, await ownMonitor(c, id)), 200);
});

app.openapi(createRoute({
  method: "delete", path: "/api/v1/monitors/{id}", tags: ["Monitors"], summary: "Delete a monitor and its history", security: secured,
  middleware: guarded, request: { params: idParam }, responses: { ...gone, ...fails },
}), async (c) => {
  const { id } = await ownMonitor(c, c.req.valid("param").id);
  await c.env.DB.prepare("DELETE FROM monitors WHERE id = ?").bind(id).run();
  return c.body(null, 204);
});

app.openapi(createRoute({
  method: "post", path: "/api/v1/monitors/{id}/run", tags: ["Monitors"], summary: "Run a check now", security: secured,
  middleware: [limit("send"), signedIn], request: { params: idParam }, responses: { ...ok(S.MonitorDetail, "The monitor after the check"), ...fails },
}), async (c) => {
  const row = await ownMonitor(c, c.req.valid("param").id);
  await runMonitor(c.env.DB, row, c.env.APP_HOST);
  return c.json(await monitorDetail(c, await ownMonitor(c, row.id)), 200);
});

// Status page

app.openapi(createRoute({
  method: "get", path: "/api/v1/status/{slug}", tags: ["Status page"], summary: "Read a public status page",
  description: `Answers are cached at the edge for ${STATUS_CACHE_SECONDS} seconds. X-Cache says HIT or MISS. It never includes the monitored URLs.`,
  request: { params: z.object({ slug: z.string().max(40) }) }, responses: { ...ok(S.StatusPage, "The page"), ...fails },
}), async (c) => {
  // The query string is left out of the cache key, so it cannot be used to skip the cache.
  const cacheKey = new Request(new URL(`/api/v1/status/${encodeURIComponent(c.req.valid("param").slug)}`, c.req.url));
  const cached = await caches.default.match(cacheKey);
  if (cached) return c.json((await cached.json()) as z.infer<typeof S.StatusPage>, 200, { "Cache-Control": "public, max-age=30", "X-Cache": "HIT" });

  if (!(await c.env.ENGINE.allow("api", clientIp(c)))) throw new ApiError(429, "rate_limited", "Too many requests. Wait a minute and try again.");
  const workspace = await c.env.DB.prepare("SELECT id, name FROM workspaces WHERE slug = ?").bind(c.req.valid("param").slug).first<{ id: string; name: string }>();
  if (!workspace) throw notFound("This status page");
  const { results } = await c.env.DB.prepare("SELECT * FROM monitors WHERE workspace_id = ? AND is_public = 1 ORDER BY created_at").bind(workspace.id).all<MonitorRow>();
  const checks = await checksFor(c.env.DB, results.map((m) => m.id), Date.now() - DAY);
  const page = {
    name: workspace.name,
    updatedAt: Date.now(),
    monitors: results.map((row, i) => ({
      name: row.name, state: row.state, stats: summarize(checks[i] ?? []),
      recent: (checks[i] ?? []).map((check) => ({ at: check.at, ok: check.ok === 1, ms: check.ms })),
    })),
  };
  c.executionCtx.waitUntil(caches.default.put(cacheKey, Response.json(page, { headers: { "Cache-Control": `public, max-age=${STATUS_CACHE_SECONDS}` } })));
  return c.json(page, 200, { "Cache-Control": "public, max-age=30", "X-Cache": "MISS" });
});

app.get("/api/health", async (c) => {
  await c.env.DB.prepare("SELECT 1").first();
  return c.json({ ok: true, version: typeof BUILD_VERSION === "string" ? BUILD_VERSION : "local" });
});

app.doc31("/openapi.json", (c) => ({
  openapi: "3.1.0",
  info: { title: "Tapwire API", version: "1.0.0", description: "Webhook inbox, API tester and uptime monitor." },
  servers: [{ url: new URL(c.req.url).origin }],
}));
