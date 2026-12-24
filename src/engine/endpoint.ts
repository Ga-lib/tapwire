import { DurableObject } from "cloudflare:workers";
import { eventKey } from "../core/event-key";
import { forwardable, send, type HeaderPair } from "../core/http";
import { fromBase64, toBase64, verify, type Provider, type Verification } from "../core/signature";

export interface EndpointConfig {
  provider: Provider;
  secret: string;
  rejectInvalid: boolean;
  reply: { status: number; contentType: "application/json" | "text/plain"; body: string; delayMs: number };
  forwardUrl: string | null;
}

export type PublicConfig = Omit<EndpointConfig, "secret"> & { hasSecret: boolean };

export interface Incoming {
  method: string;
  path: string;
  query: string;
  headers: HeaderPair[];
  body: Uint8Array;
}

export type CaptureResult =
  | { outcome: "unknown" }
  | { outcome: "limited" }
  | { outcome: "captured"; id: string; reply: EndpointConfig["reply"] }
  | { outcome: "rejected"; id: string; detail: string };

export interface CapturedSummary {
  id: string;
  seq: number;
  at: number;
  method: string;
  path: string;
  size: number;
  contentType: string;
  signature: Verification["state"];
  /** The number of the first request that carried the same event, when this one repeats it. */
  repeatOf: number | null;
}

export interface Delivery {
  id: string;
  requestId: string;
  target: string;
  kind: "forward" | "replay";
  state: "pending" | "delivered" | "failed";
  attempts: number;
  status: number | null;
  ms: number | null;
  error: string | null;
  nextAt: number | null;
  createdAt: number;
}

export interface CapturedRequest extends CapturedSummary {
  query: string;
  headers: HeaderPair[];
  body: string;
  encoding: "text" | "base64";
  signatureDetail: string;
  deliveries: Delivery[];
}

export interface EngineEnv {
  DB: D1Database;
  ENDPOINTS: DurableObjectNamespace<EndpointRoom>;
  APP_HOST: string;
}

export const DEFAULT_CONFIG: EndpointConfig = {
  provider: "none",
  secret: "",
  rejectInvalid: false,
  reply: { status: 200, contentType: "application/json", body: '{"received":true}', delayMs: 0 },
  forwardUrl: null,
};

const KEEP_REQUESTS = 200;
const KEEP_MS = 7 * 86_400_000;
const PER_MINUTE = 120;
const TICKET_MS = 60_000;
/** Waits before attempts 2 to 5. */
const BACKOFF = [10_000, 60_000, 300_000, 1_800_000];

const SUMMARY = "seq, id, at, method, path, size, content_type, signature, repeat_of";
const SCHEMA = 2;
type Row = Record<string, SqlStorageValue>;

const summary = (row: Row): CapturedSummary => ({
  id: row.id as string,
  seq: row.seq as number,
  at: row.at as number,
  method: row.method as string,
  path: row.path as string,
  size: row.size as number,
  contentType: row.content_type as string,
  signature: row.signature as Verification["state"],
  repeatOf: row.repeat_of as number | null,
});

const delivery = (row: Row): Delivery => ({
  id: row.id as string,
  requestId: row.request_id as string,
  target: row.target as string,
  kind: row.kind as Delivery["kind"],
  state: row.state as Delivery["state"],
  attempts: row.attempts as number,
  status: row.status as number | null,
  ms: row.ms as number | null,
  error: row.error as string | null,
  nextAt: row.next_at as number | null,
  createdAt: row.created_at as number,
});

/** One object per webhook URL. It stores the requests, streams them live and retries deliveries. */
export class EndpointRoom extends DurableObject<EngineEnv> {
  private config: EndpointConfig | null;
  private window = { start: 0, count: 0 };

  constructor(ctx: DurableObjectState, env: EngineEnv) {
    super(ctx, env);
    // Kept in memory, so receiving a webhook never waits for the shared database.
    this.config = ctx.storage.kv.get<EndpointConfig>("config") ?? null;
    if (this.config) this.upgrade();
  }

  /** Endpoints made by an older version get the newer columns the first time they wake up. */
  private upgrade() {
    const { kv, sql } = this.ctx.storage;
    if ((kv.get<number>("schema") ?? 1) >= SCHEMA) return;
    this.ctx.storage.transactionSync(() => {
      sql.exec("ALTER TABLE requests ADD COLUMN event_key TEXT");
      sql.exec("ALTER TABLE requests ADD COLUMN repeat_of INTEGER");
      sql.exec("CREATE INDEX requests_by_event ON requests(event_key)");
      kv.put("schema", SCHEMA);
    });
  }

  configure(change: Partial<EndpointConfig>): PublicConfig {
    if (!this.config) {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS requests (
          seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, at INTEGER NOT NULL,
          method TEXT NOT NULL, path TEXT NOT NULL, query TEXT NOT NULL, headers TEXT NOT NULL,
          body TEXT NOT NULL, encoding TEXT NOT NULL, size INTEGER NOT NULL, content_type TEXT NOT NULL,
          signature TEXT NOT NULL, signature_detail TEXT NOT NULL, event_key TEXT, repeat_of INTEGER
        );
        CREATE INDEX IF NOT EXISTS requests_by_event ON requests(event_key);
        CREATE TABLE IF NOT EXISTS deliveries (
          id TEXT PRIMARY KEY, request_id TEXT NOT NULL, target TEXT NOT NULL, kind TEXT NOT NULL,
          state TEXT NOT NULL, attempts INTEGER NOT NULL, status INTEGER, ms INTEGER, error TEXT,
          next_at INTEGER, created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS deliveries_by_request ON deliveries(request_id);
      `);
      this.ctx.storage.kv.put("schema", SCHEMA);
    }
    this.config = { ...(this.config ?? DEFAULT_CONFIG), ...change };
    this.ctx.storage.kv.put("config", this.config);
    return this.settings()!;
  }

  /** The secret goes in but never comes back out. */
  settings(): PublicConfig | null {
    if (!this.config) return null;
    const { secret, ...rest } = this.config;
    return { ...rest, hasSecret: secret !== "" };
  }

  signing(): { provider: Provider; secret: string } | null {
    return this.config && { provider: this.config.provider, secret: this.config.secret };
  }

  async capture(incoming: Incoming): Promise<CaptureResult> {
    const config = this.config;
    if (!config) return { outcome: "unknown" };
    const now = Date.now();
    if (now - this.window.start > 60_000) this.window = { start: now, count: 0 };
    if (++this.window.count > PER_MINUTE) return { outcome: "limited" };

    const check = await verify(config.provider, config.secret, incoming.headers, incoming.body, now);
    let body: string;
    let encoding: "text" | "base64" = "text";
    try {
      body = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(incoming.body);
    } catch {
      body = toBase64(incoming.body);
      encoding = "base64";
    }
    const id = crypto.randomUUID();
    const contentType = incoming.headers.find(([name]) => name.toLowerCase() === "content-type")?.[1] ?? "";
    const sql = this.ctx.storage.sql;
    const event = eventKey(incoming.headers, body);
    const first = event ? sql.exec("SELECT MIN(seq) AS seq FROM requests WHERE event_key = ?", event).one().seq : null;
    const row = sql.exec(
      `INSERT INTO requests (id, at, method, path, query, headers, body, encoding, size, content_type, signature, signature_detail, event_key, repeat_of)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING ${SUMMARY}`,
      id, now, incoming.method, incoming.path, incoming.query, JSON.stringify(incoming.headers), body, encoding,
      incoming.body.byteLength, contentType, check.state, check.detail, event, first ?? null,
    ).one();
    sql.exec("DELETE FROM requests WHERE seq <= ?", (row.seq as number) - KEEP_REQUESTS);
    this.broadcast({ type: "request", request: summary(row) });
    await this.wakeBy(now + KEEP_MS);

    const refused = config.rejectInvalid && check.state !== "valid" && check.state !== "off";
    if (refused) return { outcome: "rejected", id, detail: check.detail };
    if (config.forwardUrl) await this.queue(id, config.forwardUrl, "forward");
    return { outcome: "captured", id, reply: config.reply };
  }

  list(options: { q?: string; method?: string; signature?: string; before?: number; limit: number }) {
    if (!this.config) return { requests: [], next: null, total: 0 };
    const where: string[] = [];
    const values: SqlStorageValue[] = [];
    if (options.q) {
      const like = `%${options.q.replace(/[\\%_]/g, "\\$&")}%`;
      where.push("(path LIKE ? ESCAPE '\\' OR query LIKE ? ESCAPE '\\' OR headers LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\')");
      values.push(like, like, like, like);
    }
    if (options.method) { where.push("method = ?"); values.push(options.method); }
    if (options.signature) { where.push("signature = ?"); values.push(options.signature); }
    if (options.before) { where.push("seq < ?"); values.push(options.before); }
    const sql = this.ctx.storage.sql;
    const rows = sql.exec(
      `SELECT ${SUMMARY} FROM requests ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY seq DESC LIMIT ?`,
      ...values, options.limit + 1,
    ).toArray().map(summary);
    const more = rows.length > options.limit;
    if (more) rows.pop();
    const total = sql.exec("SELECT COUNT(*) AS n FROM requests").one().n as number;
    return { requests: rows, next: more ? rows.at(-1)!.seq : null, total };
  }

  read(id: string): CapturedRequest | null {
    if (!this.config) return null;
    const sql = this.ctx.storage.sql;
    const row = sql.exec("SELECT * FROM requests WHERE id = ?", id).toArray()[0];
    if (!row) return null;
    return {
      ...summary(row),
      query: row.query as string,
      headers: JSON.parse(row.headers as string) as HeaderPair[],
      body: row.body as string,
      encoding: row.encoding as "text" | "base64",
      signatureDetail: row.signature_detail as string,
      deliveries: sql.exec("SELECT * FROM deliveries WHERE request_id = ? ORDER BY created_at DESC LIMIT 50", id).toArray().map(delivery),
    };
  }

  clear(): void {
    if (!this.config) return;
    this.ctx.storage.sql.exec("DELETE FROM requests; DELETE FROM deliveries;");
    this.broadcast({ type: "cleared" });
  }

  /** Sends a stored request again and waits for the answer. Replays are not retried. */
  async replay(requestId: string, target: string): Promise<Delivery | null> {
    if (!this.read(requestId)) return null;
    return this.attempt(this.addDelivery(requestId, target, "replay"));
  }

  ticket(): string {
    const ticket = crypto.randomUUID();
    this.ctx.storage.kv.put(`ticket:${ticket}`, Date.now() + TICKET_MS);
    return ticket;
  }

  /** Browsers cannot send a header with a WebSocket, so the link carries a ticket that works once. */
  override fetch(request: Request): Response {
    const key = `ticket:${new URL(request.url).searchParams.get("ticket") ?? ""}`;
    const expires = this.ctx.storage.kv.get<number>(key);
    this.ctx.storage.kv.delete(key);
    if (!expires || expires < Date.now()) return Response.json({ error: { code: "bad_ticket", message: "The live link has expired. Ask for a new ticket." } }, { status: 401 });
    if (this.ctx.getWebSockets().length >= 20) return Response.json({ error: { code: "too_many", message: "Too many live connections." } }, { status: 429 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    return new Response(null, { status: 101, webSocket: client });
  }

  override webSocketClose(socket: WebSocket, code: number): void {
    // 1005 and 1006 are reserved and cannot be sent back.
    socket.close(code === 1005 || code === 1006 ? 1000 : code);
  }

  async destroy(): Promise<void> {
    for (const socket of this.ctx.getWebSockets()) socket.close(1000, "Endpoint deleted");
    this.config = null;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  override async alarm(): Promise<void> {
    if (!this.config) return;
    const now = Date.now();
    const sql = this.ctx.storage.sql;
    sql.exec("DELETE FROM requests WHERE at < ?", now - KEEP_MS);
    sql.exec("DELETE FROM deliveries WHERE request_id NOT IN (SELECT id FROM requests)");
    for (const [key, expires] of this.ctx.storage.kv.list<number>({ prefix: "ticket:" })) {
      if (expires < now) this.ctx.storage.kv.delete(key);
    }
    const due = sql.exec("SELECT * FROM deliveries WHERE state = 'pending' AND next_at <= ? ORDER BY next_at LIMIT 10", now).toArray().map(delivery);
    await Promise.all(due.map((item) => this.attempt(item)));

    const next = sql.exec("SELECT MIN(next_at) AS at FROM deliveries WHERE state = 'pending'").one().at as number | null;
    const oldest = sql.exec("SELECT MIN(at) AS at FROM requests").one().at as number | null;
    if (next !== null) await this.wakeBy(Math.max(next, Date.now()));
    else if (oldest !== null) await this.wakeBy(oldest + KEEP_MS);
  }

  private addDelivery(requestId: string, target: string, kind: Delivery["kind"]): Delivery {
    const now = Date.now();
    return delivery(this.ctx.storage.sql.exec(
      "INSERT INTO deliveries (id, request_id, target, kind, state, attempts, next_at, created_at) VALUES (?, ?, ?, ?, 'pending', 0, ?, ?) RETURNING *",
      crypto.randomUUID(), requestId, target, kind, kind === "forward" ? now : null, now,
    ).one());
  }

  private async queue(requestId: string, target: string, kind: Delivery["kind"]) {
    this.addDelivery(requestId, target, kind);
    await this.wakeBy(Date.now());
  }

  private async attempt(item: Delivery): Promise<Delivery> {
    const request = this.read(item.requestId);
    const attempts = item.attempts + 1;
    const result = request
      ? await send({
          method: request.method,
          url: item.target,
          headers: [...forwardable(request.headers), ["x-tapwire-request", request.id], ["x-tapwire-attempt", String(attempts)]],
          body: request.encoding === "base64" ? fromBase64(request.body)! : request.body,
        }, this.env.APP_HOST)
      : null;
    const ok = result?.status != null && result.status >= 200 && result.status < 300;
    const wait = item.kind === "forward" && request ? BACKOFF[attempts - 1] : undefined;
    const state = ok ? "delivered" : wait === undefined ? "failed" : "pending";
    const error = ok ? null : result?.error ?? (request ? `The target answered ${result?.status}.` : "The request was deleted.");
    const updated = this.ctx.storage.sql.exec(
      "UPDATE deliveries SET state = ?, attempts = ?, status = ?, ms = ?, error = ?, next_at = ? WHERE id = ? RETURNING *",
      state, attempts, result?.status ?? null, result?.ms ?? null, error, state === "pending" ? Date.now() + wait! : null, item.id,
    ).toArray()[0];
    // The row is gone when someone cleared the inbox while the request was on its way.
    const current = updated ? delivery(updated) : { ...item, state: "failed" as const, attempts, error };
    this.broadcast({ type: "delivery", delivery: current });
    return current;
  }

  private async wakeBy(at: number) {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > at) await this.ctx.storage.setAlarm(at);
  }

  private broadcast(message: unknown) {
    const text = JSON.stringify(message);
    for (const socket of this.ctx.getWebSockets()) {
      try {
        socket.send(text);
      } catch {
        // The socket closed between listing and sending.
      }
    }
  }
}
