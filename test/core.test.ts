import { describe, expect, it } from "vitest";
import { evaluate, readPath } from "../src/core/assertions";
import { blockedReason } from "../src/core/guard";
import { forwardable, type HttpResult } from "../src/core/http";
import { PROVIDERS, sign, verify, type Provider } from "../src/core/signature";
import { percentile, summarize } from "../src/api/stats";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("URL guard", () => {
  it.each([
    "http://localhost/", "http://127.0.0.1/", "http://2130706433/", "http://0x7f.1/", "http://10.1.2.3/", "http://172.20.0.1/",
    "http://192.168.1.1/", "http://169.254.169.254/latest/meta-data", "http://[::1]/", "http://intranet/", "http://db.internal/",
    "http://api.localhost./", "ftp://example.com/", "file:///etc/passwd", "https://user:pass@example.com/", "https://example.com:22/",
    "https://tapwire.pages.dev/h/x", "https://preview.tapwire.pages.dev/", "not a url",
  ])("blocks %s", (url) => expect(blockedReason(url, "tapwire.pages.dev")).toBeTypeOf("string"));

  it.each(["https://example.com/hook?a=1", "http://example.com:8080/", "https://172.15.0.1/", "https://tapwire.pages.dev.example.com/"])(
    "allows %s", (url) => expect(blockedReason(url, "tapwire.pages.dev")).toBeNull());
});

describe("signatures", () => {
  const secrets: Record<string, string> = { standard: "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw" };
  const providers = PROVIDERS.filter((p) => p !== "none");

  it.each(providers)("accepts what it signed for %s and rejects a changed body", async (provider: Provider) => {
    const secret = secrets[provider] ?? "topsecret";
    const headers = await sign(provider, secret, '{"a":1}');
    expect((await verify(provider, secret, headers, bytes('{"a":1}'))).state).toBe("valid");
    expect((await verify(provider, secret, headers, bytes('{"a":2}'))).state).toBe("invalid");
    expect((await verify(provider, "other", headers, bytes('{"a":1}'))).state).toBe("invalid");
    expect((await verify(provider, secret, [], bytes('{"a":1}'))).state).toBe("missing");
  });

  it("matches the example in GitHub's documentation", async () => {
    const headers = [["X-Hub-Signature-256", "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17"]] as [string, string][];
    expect((await verify("github", "It's a Secret to Everybody", headers, bytes("Hello, World!"))).state).toBe("valid");
  });

  it("matches the example in the Standard Webhooks specification", async () => {
    const headers: [string, string][] = [
      ["webhook-id", "msg_p5jXN8AQM9LWM0D4loKWxJek"], ["webhook-timestamp", "1614265330"],
      ["webhook-signature", "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE="],
    ];
    expect((await verify("standard", secrets.standard!, headers, bytes('{"test": 2432232314}'), 1614265330_000)).state).toBe("valid");
  });

  it.each(["stripe", "slack", "standard"] as const)("reports an old %s timestamp", async (provider) => {
    const headers = await sign(provider, "topsecret", "{}", Date.now() - 10 * 60_000);
    expect((await verify(provider, "topsecret", headers, bytes("{}"))).state).toBe("expired");
  });

  it("does not crash on malformed headers", async () => {
    for (const value of ["", "=", "t=,v1=zz", "sha256=xyz", "v1,%%%"]) {
      const headers = ["x-hub-signature-256", "stripe-signature", "x-shopify-hmac-sha256", "x-signature"].map((n) => [n, value] as [string, string]);
      for (const provider of ["github", "stripe", "shopify", "hmac"] as const) {
        expect(["invalid", "missing"]).toContain((await verify(provider, "s", headers, bytes("{}"))).state);
      }
    }
  });
});

describe("assertions", () => {
  const result: HttpResult = {
    status: 200, ms: 120, headers: [["content-type", "application/json"]], body: '{"data":{"items":[{"id":7}],"name":"x"}}', size: 40, truncated: false, error: null,
  };
  it("reads nested paths and never inherited ones", () => {
    expect(readPath(JSON.parse(result.body), "data.items[0].id")).toBe(7);
    expect(readPath({}, "constructor.name")).toBeUndefined();
  });
  it("checks each kind", () => {
    const outcomes = evaluate([
      { type: "status", equals: 200 }, { type: "latency", below: 100 }, { type: "header", name: "Content-Type", contains: "JSON" },
      { type: "body", contains: "items" }, { type: "json", path: "data.items[0].id", equals: "7" }, { type: "json", path: "data.name", equals: "y" },
    ], result).map((r) => r.ok);
    expect(outcomes).toEqual([true, false, true, true, true, false]);
  });
  it("expects a 2xx or 3xx when there are no checks", () => {
    expect(evaluate([], { ...result, status: 404 })[0]!.ok).toBe(false);
    expect(evaluate([], { ...result, status: 301 })[0]!.ok).toBe(true);
  });
  it("fails every check when there was no answer", () => {
    expect(evaluate([{ type: "latency", below: 5000 }], { ...result, status: null, error: "No answer" })).toEqual([{ ok: false, message: "No answer" }]);
  });
});

describe("figures", () => {
  it("uses the nearest-rank percentile", () => {
    const list = Array.from({ length: 100 }, (_, i) => i + 1);
    expect([percentile(list, 50), percentile(list, 95), percentile([], 50), percentile([9], 95)]).toEqual([50, 95, null, 9]);
  });
  it("never rounds a failure up to 100%", () => {
    const checks = Array.from({ length: 30_000 }, (_, i) => ({ ok: i ? 1 : 0, ms: 10, status: 200 }));
    expect(summarize(checks).uptime).toBe(99.99);
  });
});

it("drops connection and client address headers when forwarding", () => {
  const kept = forwardable([["Host", "a"], ["CF-Connecting-IP", "1"], ["X-Forwarded-For", "1"], ["Content-Length", "3"], ["Stripe-Signature", "t=1"]]);
  expect(kept).toEqual([["Stripe-Signature", "t=1"]]);
});
