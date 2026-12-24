import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { sign } from "../src/core/signature";
import { call, Client, env, type EndpointJson, type PageJson, type RequestJson } from "./helpers";

const make = (client: Client, extra: object = {}) => client.expect<EndpointJson>(201, "POST", "/endpoints", { name: "Orders", ...extra });
const inbox = (client: Client, id: string, query = "") => client.expect<PageJson>(200, "GET", `/endpoints/${id}/requests${query}`);
const only = async (client: Client, id: string) => {
  const page = await inbox(client, id);
  return client.expect<RequestJson>(200, "GET", `/endpoints/${id}/requests/${page.requests[0]!.id}`);
};

describe("receiving", () => {
  it("stores the method, path, query, headers and exact body", async () => {
    const client = await Client.create();
    const { id } = await make(client);
    const response = await call(`/h/${id}/paid/now?ref=9`, { method: "PUT", body: '{"total": 1850}', headers: { "x-shop": "Dhaka", "cf-connecting-ip": "198.51.100.9" } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true });
    const stored = await only(client, id);
    expect(stored).toMatchObject({ method: "PUT", path: "/paid/now", query: "?ref=9", body: '{"total": 1850}', encoding: "text" });
    expect(stored.headers).toContainEqual(["x-shop", "Dhaka"]);
    expect(JSON.stringify(stored.headers)).not.toContain("198.51.100.9");
  });

  it("keeps binary bodies as base64", async () => {
    const client = await Client.create();
    const { id } = await make(client);
    await call(`/h/${id}`, { method: "POST", body: new Uint8Array([255, 0, 254]) });
    expect(await only(client, id)).toMatchObject({ body: "/wD+", encoding: "base64" });
  });

  it("refuses unknown addresses and bodies over 256 KB", async () => {
    const client = await Client.create();
    const { id } = await make(client);
    expect((await call(`/h/${"a".repeat(20)}`, { method: "POST" })).status).toBe(404);
    expect((await call("/h/nope", { method: "POST" })).status).toBe(404);
    expect((await call(`/h/${id}`, { method: "POST", body: "x".repeat(256 * 1024 + 1) })).status).toBe(413);
    expect((await inbox(client, id)).total).toBe(0);
  });

  it("sends the custom reply in a form a browser will not run", async () => {
    const client = await Client.create();
    const { id } = await make(client, { reply: { status: 202, contentType: "text/plain", body: "<script>1</script>", delayMs: 0 } });
    const response = await call(`/h/${id}`, { method: "POST" });
    expect(response.status).toBe(202);
    expect(response.headers.get("content-type")).toBe("text/plain");
    expect(response.headers.get("content-security-policy")).toContain("sandbox");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    await client.expect(422, "PATCH", `/endpoints/${id}`, { reply: { status: 200, contentType: "text/html", body: "", delayMs: 0 } });
  });

  it("checks signatures and can refuse bad ones", async () => {
    const client = await Client.create();
    const { id } = await make(client, { provider: "github", secret: "s3cret", rejectInvalid: true });
    expect((await call(`/h/${id}`, { method: "POST", body: "{}" })).status).toBe(401);
    const headers = await sign("github", "s3cret", "{}");
    expect((await call(`/h/${id}`, { method: "POST", body: "{}", headers })).status).toBe(200);
    expect((await inbox(client, id)).requests.map((r) => r.signature)).toEqual(["valid", "missing"]);
    expect((await inbox(client, id, "?signature=missing")).requests).toHaveLength(1);
  });

  it("never returns the signing secret", async () => {
    const client = await Client.create();
    const endpoint = await make(client, { provider: "stripe", secret: "whsec_hidden" });
    const text = JSON.stringify([endpoint, await client.expect(200, "GET", `/endpoints/${endpoint.id}`)]);
    expect(text).not.toContain("whsec_hidden");
    expect(endpoint.hasSecret).toBe(true);
  });

  it("limits one endpoint to 120 requests a minute", async () => {
    const client = await Client.create();
    const { id } = await make(client);
    const answers = await Promise.all(Array.from({ length: 125 }, () => call(`/h/${id}`, { method: "POST" })));
    expect(answers.filter((r) => r.status === 429)).toHaveLength(5);
  });
});

describe("repeated events", () => {
  it("points to the first request with the same event ID", async () => {
    const client = await Client.create();
    const { id } = await make(client);
    const post = (headers: Record<string, string>, body = "{}") => call(`/h/${id}`, { method: "POST", body, headers });
    await post({ "webhook-id": "msg_1" });
    await post({ "webhook-id": "msg_2" });
    await post({ "webhook-id": "msg_1" });
    await post({ "webhook-id": "msg_1" });
    await post({ "stripe-signature": "t=1,v1=00" }, '{"id":"evt_1"}');
    await post({ "stripe-signature": "t=2,v1=11" }, '{"id":"evt_1"}');
    await post({}, '{"id":"evt_1"}');
    const seen = (await inbox(client, id)).requests.toReversed().map((r) => r.repeatOf);
    expect(seen).toEqual([null, null, 1, 1, null, 5, null]);
  });

  it("upgrades an endpoint that an older version created", async () => {
    const client = await Client.create();
    const { id } = await make(client);
    await call(`/h/${id}/old`, { method: "POST", headers: { "webhook-id": "a" } });
    const room = env.ENDPOINTS.getByName(id);
    await runInDurableObject(room, (_, state) => {
      state.storage.sql.exec("DROP INDEX requests_by_event; ALTER TABLE requests DROP COLUMN event_key; ALTER TABLE requests DROP COLUMN repeat_of;");
      state.storage.kv.delete("schema");
    });
    await evictDurableObject(room);
    await call(`/h/${id}/new`, { method: "POST", headers: { "webhook-id": "b" } });
    expect((await inbox(client, id)).requests.map((r) => [r.path, r.repeatOf])).toEqual([["/new", null], ["/old", null]]);
  });
});

describe("share links", () => {
  it("shows one request without its secrets, until it is turned off", async () => {
    const client = await Client.create();
    const { id } = await make(client);
    await call(`/h/${id}?token=abc123&page=2`, { method: "POST", body: "hello", headers: { authorization: "Bearer abc123", "x-shop": "dhaka", "x-hub-signature-256": "sha256=99" } });
    const path = `/endpoints/${id}/requests/${(await inbox(client, id)).requests[0]!.id}/share`;
    const link = await client.expect<{ url: string }>(201, "POST", path);
    expect((await client.expect<{ url: string }>(201, "POST", path)).url).toBe(link.url);
    const share = link.url.split("/").at(-1)!;
    const text = await (await call(`/api/v1/shared/${share}`)).text();
    expect(text).toContain("hello");
    expect(text).toContain("dhaka");
    expect(text).toContain("page=2");
    expect(text).not.toMatch(/abc123|sha256=99/);
    expect(text).not.toContain(id);
    await (await Client.create()).expect(404, "DELETE", path);
    await client.expect(204, "DELETE", path);
    expect((await call(`/api/v1/shared/${share}`)).status).toBe(404);
  });

  it("stops working when it expires", async () => {
    const client = await Client.create();
    const { id } = await make(client);
    await call(`/h/${id}`, { method: "POST" });
    const link = await client.expect<{ url: string }>(201, "POST", `/endpoints/${id}/requests/${(await inbox(client, id)).requests[0]!.id}/share`);
    await env.DB.prepare("UPDATE shares SET expires_at = 1 WHERE endpoint_id = ?").bind(id).run();
    expect((await call(`/api/v1/shared/${link.url.split("/").at(-1)}`)).status).toBe(404);
  });
});

describe("inbox", () => {
  it("searches text literally and pages through results", async () => {
    const client = await Client.create();
    const { id } = await make(client);
    for (let i = 0; i < 5; i++) await call(`/h/${id}/n${i}`, { method: "POST", body: i === 3 ? "100% sure" : "plain" });
    expect((await inbox(client, id, `?q=${encodeURIComponent("100%")}`)).requests.map((r) => r.path)).toEqual(["/n3"]);
    expect((await inbox(client, id, "?q=%25")).requests).toHaveLength(1);
    const first = await inbox(client, id, "?limit=2");
    const second = await inbox(client, id, `?limit=2&before=${first.next}`);
    expect([...first.requests, ...second.requests].map((r) => r.path)).toEqual(["/n4", "/n3", "/n2", "/n1"]);
    expect(first.total).toBe(5);
  });

  it("creates signed samples for each provider", async () => {
    const client = await Client.create();
    const { id } = await make(client);
    for (const provider of ["github", "stripe", "shopify", "slack", "standard", "hmac"]) {
      await client.expect(200, "PATCH", `/endpoints/${id}`, { provider, secret: "topsecret" });
      await client.expect(201, "POST", `/endpoints/${id}/sample`);
      expect((await inbox(client, id)).requests[0]!.signature, provider).toBe("valid");
    }
  });

  it("streams new requests to a ticket holder, once per ticket", async () => {
    const client = await Client.create();
    const { id } = await make(client);
    const { ticket } = await client.expect<{ ticket: string }>(201, "POST", `/endpoints/${id}/ticket`);
    const path = `/api/v1/endpoints/${id}/live?ticket=${ticket}`;
    const response = await call(path, { headers: { upgrade: "websocket" } });
    expect(response.status).toBe(101);
    const socket = response.webSocket!;
    socket.accept();
    const message = new Promise<string>((resolve) => socket.addEventListener("message", (e) => resolve(e.data as string), { once: true }));
    await call(`/h/${id}/live`, { method: "POST" });
    expect(JSON.parse(await message)).toMatchObject({ type: "request", request: { path: "/live" } });
    expect((await call(path, { headers: { upgrade: "websocket" } })).status).toBe(401);
    socket.close();
  });
});

describe("delivery", () => {
  it("replays the same body and signature to another URL", async () => {
    const client = await Client.create();
    const { id } = await make(client);
    await call(`/h/${id}`, { method: "POST", body: "payload", headers: { "x-signature": "abc" } });
    const page = await inbox(client, id);
    const path = `/endpoints/${id}/requests/${page.requests[0]!.id}/replay`;
    expect(await client.expect(201, "POST", path, { url: "https://echo.example.com/x" })).toMatchObject({ state: "delivered", status: 200, kind: "replay" });
    expect(await client.expect(201, "POST", path, { url: "https://broken.example.com/x" })).toMatchObject({ state: "failed", status: 500, attempts: 1 });
    await client.expect(422, "POST", path, { url: "http://127.0.0.1/" });
  });

  it("forwards, then retries with growing waits and gives up after five attempts", async () => {
    const client = await Client.create();
    const { id } = await make(client, { forwardUrl: "https://broken.example.com/" });
    const room = env.ENDPOINTS.getByName(id);
    await call(`/h/${id}`, { method: "POST", body: "x" });
    await expect.poll(async () => (await only(client, id)).deliveries[0]?.attempts).toBe(1);
    const { nextAt, state } = (await only(client, id)).deliveries[0]!;
    expect(state).toBe("pending");
    expect(nextAt! - Date.now()).toBeGreaterThan(5_000);
    // Running the alarm early must not send before the wait is over.
    await runDurableObjectAlarm(room);
    expect((await only(client, id)).deliveries[0]!.attempts).toBe(1);
    // Skip each wait and let the remaining four attempts run.
    for (let attempt = 2; attempt <= 5; attempt++) {
      await runInDurableObject(room, (_, state) => void state.storage.sql.exec("UPDATE deliveries SET next_at = 1"));
      await runDurableObjectAlarm(room);
      expect((await only(client, id)).deliveries[0]!.attempts).toBe(attempt);
    }
    expect((await only(client, id)).deliveries[0]).toMatchObject({ state: "failed", nextAt: null });
  });

  it("marks a successful forward as delivered", async () => {
    const client = await Client.create();
    const { id } = await make(client, { forwardUrl: "https://echo.example.com/" });
    await call(`/h/${id}`, { method: "POST", body: "x" });
    await expect.poll(async () => (await only(client, id)).deliveries[0]?.state).toBe("delivered");
  });
});
