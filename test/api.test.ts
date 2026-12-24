import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { cleanUp, runDueMonitors } from "../src/engine";
import { call, Client, env, type EndpointJson, type MonitorJson } from "./helpers";

const monitor = (url: string, extra: object = {}) => ({ name: "Shop API", request: { url }, ...extra });

describe("access", () => {
  it("needs a valid key", async () => {
    await new Client().expect(401, "GET", "/workspace");
    await new Client(`tw_${"x".repeat(32)}`).expect(401, "GET", "/workspace");
  });

  it("stores only a hash of the key", async () => {
    const client = await Client.create();
    const rows = await env.DB.prepare("SELECT * FROM workspaces").all();
    expect(JSON.stringify(rows.results)).not.toContain(client.key);
  });

  it("replaces the key and stops the old one at once", async () => {
    const client = await Client.create();
    const old = client.key;
    client.key = (await client.expect<{ key: string }>(201, "POST", "/workspace/key")).key;
    await client.expect(200, "GET", "/workspace");
    client.key = old;
    await client.expect(401, "GET", "/workspace");
  });

  it("hides one workspace from another on every route", async () => {
    const [owner, other] = [await Client.create(), await Client.create()];
    const endpoint = await owner.expect<EndpointJson>(201, "POST", "/endpoints", { name: "Mine" });
    const mine = await owner.expect<MonitorJson>(201, "POST", "/monitors", monitor("https://json.example.com/"));
    const attempts: [string, string, unknown?][] = [
      ["GET", `/endpoints/${endpoint.id}`], ["PATCH", `/endpoints/${endpoint.id}`, { name: "x" }], ["DELETE", `/endpoints/${endpoint.id}`],
      ["GET", `/endpoints/${endpoint.id}/requests`], ["DELETE", `/endpoints/${endpoint.id}/requests`], ["GET", `/endpoints/${endpoint.id}/requests/x`],
      ["POST", `/endpoints/${endpoint.id}/requests/x/replay`, { url: "https://example.com" }], ["POST", `/endpoints/${endpoint.id}/sample`],
      ["POST", `/endpoints/${endpoint.id}/requests/x/share`], ["DELETE", `/endpoints/${endpoint.id}/requests/x/share`],
      ["POST", `/endpoints/${endpoint.id}/ticket`], ["GET", `/monitors/${mine.id}`], ["PUT", `/monitors/${mine.id}`, monitor("https://json.example.com/")],
      ["POST", `/monitors/${mine.id}/run`], ["DELETE", `/monitors/${mine.id}`],
    ];
    for (const [method, path, body] of attempts) await other.expect(404, method, path, body);
  });

  it("limits how fast one address can create workspaces", async () => {
    const client = new Client();
    const codes = [];
    for (let i = 0; i < 7; i++) codes.push((await client.request("POST", "/workspaces")).status);
    expect(codes).toContain(429);
  });

  it("explains bad input, bad JSON and unknown routes in the same shape", async () => {
    const client = await Client.create();
    expect(await client.expect(422, "POST", "/endpoints", { name: " " })).toMatchObject({ error: { code: "invalid_input", message: "name: Give it a name." } });
    const broken = await call("/api/v1/endpoints", { method: "POST", body: "{", headers: { authorization: `Bearer ${client.key}`, "content-type": "application/json", "cf-connecting-ip": client.ip } });
    expect(broken.status).toBe(400);
    expect(await broken.json()).toHaveProperty("error.message");
    expect((await call("/api/v1/nothing")).status).toBe(404);
  });
});

describe("limits", () => {
  it("stops at 10 endpoints, even when they are created at the same time", async () => {
    const client = await Client.create();
    const answers = await Promise.all(Array.from({ length: 13 }, (_, i) => client.request("POST", "/endpoints", { name: `E${i}` })));
    expect(answers.filter((r) => r.status === 201)).toHaveLength(10);
  });
});

describe("tester", () => {
  it("sends the request and runs the checks", async () => {
    const client = await Client.create();
    const answer = await client.expect<{ passed: boolean; results: { ok: boolean }[]; body: string }>(200, "POST", "/send", {
      request: { method: "POST", url: "https://echo.example.com/", headers: [["x-a", "1"], ["cf-connecting-ip", "9.9.9.9"]], body: "hello" },
      assertions: [{ type: "status", equals: 200 }, { type: "json", path: "body", equals: "hello" }, { type: "json", path: "headers.x-a", equals: "1" }],
    });
    expect(answer.passed).toBe(true);
    expect(answer.body).not.toContain("9.9.9.9");
  });

  it("does not follow redirects and cuts long answers", async () => {
    const client = await Client.create();
    expect(await client.expect(200, "POST", "/send", { request: { url: "https://redirect.example.com/" } })).toMatchObject({ status: 302 });
    expect(await client.expect(200, "POST", "/send", { request: { url: "https://large.example.com/" } })).toMatchObject({ truncated: true, size: 65536 });
    await client.expect(422, "POST", "/send", { request: { url: "http://10.0.0.1/" } });
  });
});

describe("monitors", () => {
  it("goes down on the second failure in a row, opens an incident and recovers", async () => {
    const client = await Client.create();
    const made = await client.expect<MonitorJson>(201, "POST", "/monitors", monitor("https://broken.example.com/", { alertUrl: "https://echo.example.com/" }));
    expect(made.state).toBe("pending");
    const down = await client.expect<MonitorJson>(200, "POST", `/monitors/${made.id}/run`);
    expect(down.state).toBe("down");
    expect(down.incidents).toHaveLength(1);
    expect(down.incidents[0]!.endedAt).toBeNull();
    await client.expect(200, "PUT", `/monitors/${made.id}`, monitor("https://json.example.com/", { assertions: [{ type: "json", path: "data.items[0].id", equals: "7" }] }));
    const up = await client.expect<MonitorJson>(200, "POST", `/monitors/${made.id}/run`);
    expect(up.state).toBe("up");
    expect(up.incidents[0]!.endedAt).toBeTypeOf("number");
    expect(up.stats).toMatchObject({ checks: 3, uptime: 33.33 });
  });

  it("runs each due monitor once, even if two ticks overlap", async () => {
    const client = await Client.create();
    const made = await client.expect<MonitorJson>(201, "POST", "/monitors", monitor("https://json.example.com/"));
    await env.DB.prepare("UPDATE monitors SET next_run_at = 0 WHERE id = ?").bind(made.id).run();
    const now = Date.now();
    const counts = await Promise.all([runDueMonitors(env, now), runDueMonitors(env, now)]);
    expect(counts[0]! + counts[1]!).toBe(1);
    expect(await runDueMonitors(env, now)).toBe(0);
    expect((await client.expect<MonitorJson>(200, "GET", `/monitors/${made.id}`)).recent).toHaveLength(2);
  });

  it("answers 304 when the list has not changed", async () => {
    const client = await Client.create();
    const first = await client.request("GET", "/monitors");
    const tag = first.headers.get("etag")!;
    expect(first.headers.get("cache-control")).toBe("private, no-cache");
    const second = await call("/api/v1/monitors", { headers: { authorization: `Bearer ${client.key}`, "if-none-match": tag, "cf-connecting-ip": client.ip } });
    expect(second.status).toBe(304);
  });
});

describe("status page", () => {
  it("shows public monitors only, hides URLs and is cached", async () => {
    const client = await Client.create();
    await client.expect(200, "PATCH", "/workspace", { name: "Shop", slug: "shop-status" });
    await client.expect(201, "POST", "/monitors", monitor("https://json.example.com/private-path", { name: "Visible", public: true }));
    await client.expect(201, "POST", "/monitors", monitor("https://json.example.com/", { name: "Hidden" }));
    const first = await call("/api/v1/status/shop-status");
    const text = await first.text();
    expect(first.headers.get("x-cache")).toBe("MISS");
    expect(text).toContain("Visible");
    expect(text).not.toContain("Hidden");
    expect(text).not.toContain("private-path");
    await expect.poll(async () => {
      const again = await call("/api/v1/status/shop-status?skip=1");
      await again.text();
      return again.headers.get("x-cache");
    }).toBe("HIT");
  });

  it("does not allow two workspaces to share an address", async () => {
    const [a, b] = [await Client.create(), await Client.create()];
    await a.expect(200, "PATCH", "/workspace", { slug: "same-one" });
    await b.expect(409, "PATCH", "/workspace", { slug: "same-one" });
  });
});

describe("cleaning up", () => {
  it("deletes a workspace with its endpoints, monitors and captured requests", async () => {
    const client = await Client.create();
    const { id } = await client.expect<EndpointJson>(201, "POST", "/endpoints", { name: "Temp" });
    await client.expect(201, "POST", "/monitors", monitor("https://json.example.com/"));
    await client.expect(204, "DELETE", "/workspace");
    await client.expect(401, "GET", "/workspace");
    expect((await call(`/h/${id}`, { method: "POST" })).status).toBe(404);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM endpoints WHERE id = ?").bind(id).first("n")).toBe(0);
  });

  it("removes old checks and forgotten workspaces but keeps pinned ones", async () => {
    const [stale, pinned] = [await Client.create(), await Client.create()];
    const { id } = await pinned.expect<MonitorJson>(201, "POST", "/monitors", monitor("https://json.example.com/"));
    await env.DB.batch([
      env.DB.prepare("UPDATE workspaces SET last_seen_at = 0"),
      env.DB.prepare("UPDATE workspaces SET pinned = 1 WHERE id = (SELECT workspace_id FROM monitors WHERE id = ?)").bind(id),
      env.DB.prepare("INSERT INTO checks (monitor_id, at, ok) VALUES (?, 1, 1)").bind(id),
    ]);
    const ctx = createExecutionContext();
    ctx.waitUntil(cleanUp(env, Date.now()));
    await waitOnExecutionContext(ctx);
    await stale.expect(401, "GET", "/workspace");
    expect((await pinned.expect<MonitorJson>(200, "GET", `/monitors/${id}`)).recent).toHaveLength(1);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM checks WHERE at = 1").first("n")).toBe(0);
  });
});

it("describes every API route in the OpenAPI document", async () => {
  const doc = (await (await call("/openapi.json")).json()) as { openapi: string; paths: Record<string, object> };
  expect(doc.openapi).toBe("3.1.0");
  expect(Object.values(doc.paths).flatMap((p) => Object.keys(p)).length).toBeGreaterThanOrEqual(27);
});
