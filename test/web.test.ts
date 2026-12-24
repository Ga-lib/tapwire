import { describe, expect, it } from "vitest";
import { eventKey } from "../src/core/event-key";
import { parseCurl } from "../web/src/curl";
import { diffLines } from "../web/src/diff";
import { toCurl } from "../web/src/format";

describe("cURL import", () => {
  it("reads quotes, line breaks and repeated headers", () => {
    expect(parseCurl(`curl -X PUT 'https://api.example.com/a?b=1' \\\n  -H "Accept: application/json" -H 'X-Note: it'\\''s fine' \\\n --data-raw '{"a": "b"}' --compressed -s`)).toEqual({
      method: "PUT", url: "https://api.example.com/a?b=1", headers: "Accept: application/json\nX-Note: it's fine\nContent-Type: application/x-www-form-urlencoded", body: '{"a": "b"}',
    });
  });
  it("follows cURL's own defaults", () => {
    expect(parseCurl("curl example.com")).toMatchObject({ method: "GET", url: "example.com", body: "" });
    expect(parseCurl("curl -da=1 -d b=2 example.com")).toMatchObject({ method: "POST", body: "a=1&b=2" });
    expect(parseCurl("curl -G -d q=x https://example.com/s")).toMatchObject({ method: "GET", url: "https://example.com/s?q=x", body: "" });
    expect(parseCurl("curl --json '{}' https://example.com").headers).toBe("Content-Type: application/json\nAccept: application/json");
    expect(parseCurl("curl -u me:pw https://example.com").headers).toBe("Authorization: Basic bWU6cHc=");
    expect(parseCurl("curl -o out.txt --max-time 5 https://example.com").url).toBe("https://example.com");
  });
  it("explains what it cannot do", () => {
    expect(() => parseCurl("wget https://example.com")).toThrow("curl");
    expect(() => parseCurl("curl -d @file.json https://example.com")).toThrow("file");
    expect(() => parseCurl("curl -F a=@b https://example.com")).toThrow("-F");
    expect(() => parseCurl("curl -H")).toThrow("value");
  });
  it("reads back what Copy as cURL writes", () => {
    const request = { method: "POST", url: "https://example.com/x", headers: [["Content-Type", "text/plain"], ["X-A", "it's"]] as [string, string][], body: "line 1\nline '2' \\ $HOME" };
    expect(parseCurl(toCurl(request))).toEqual({ method: "POST", url: request.url, headers: "Content-Type: text/plain\nX-A: it's", body: request.body });
  });
});

it("finds the lines that changed", () => {
  expect(diffLines("a\nb\nc", "a\nx\nc\nd")).toEqual([
    { kind: "same", text: "a" }, { kind: "removed", text: "b" }, { kind: "added", text: "x" }, { kind: "same", text: "c" }, { kind: "added", text: "d" },
  ]);
  expect(diffLines("x\n".repeat(2000), "")).toBeNull();
});

it("takes an event ID only from places where senders put one", () => {
  expect(eventKey([["X-GitHub-Delivery", "1"]], "")).toBe("x-github-delivery:1");
  expect(eventKey([["Stripe-Signature", "t"]], '{"id":"evt_1"}')).toBe("id:evt_1");
  expect(eventKey([["X-Slack-Signature", "t"]], '{"event_id":"Ev1"}')).toBe("event_id:Ev1");
  expect(eventKey([], '{"id":"evt_1"}')).toBeNull();
  expect(eventKey([["Stripe-Signature", "t"]], "null")).toBeNull();
  expect(eventKey([["Stripe-Signature", "t"]], "not json")).toBeNull();
});
