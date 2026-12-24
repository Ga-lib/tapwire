import { env as rawEnv, exports } from "cloudflare:workers";
import { expect } from "vitest";
import type { AppEnv } from "../src/api/env";

export const env = rawEnv as unknown as AppEnv;
export const ORIGIN = "https://tapwire.pages.dev";

let visitor = 0;

export function call(path: string, init: RequestInit = {}): Promise<Response> {
  return (exports as unknown as { default: Fetcher }).default.fetch(new Request(ORIGIN + path, init));
}

/** Each client gets its own address, so tests do not share a rate limit. */
export class Client {
  readonly ip = `203.0.113.${++visitor}`;
  constructor(public key = "") {}

  static async create(): Promise<Client> {
    const client = new Client();
    client.key = (await client.expect<{ key: string }>(201, "POST", "/workspaces")).key;
    return client;
  }

  request(method: string, path: string, body?: unknown): Promise<Response> {
    return call(`/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${this.key}`, "cf-connecting-ip": this.ip, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  async expect<T>(status: number, method: string, path: string, body?: unknown): Promise<T> {
    const response = await this.request(method, path, body);
    const text = await response.text();
    expect(response.status, text).toBe(status);
    return (text ? JSON.parse(text) : undefined) as T;
  }
}

export interface EndpointJson { id: string; url: string; name: string; hasSecret: boolean; provider: string }
export interface PageJson { requests: { id: string; seq: number; path: string; signature: string; repeatOf: number | null }[]; next: number | null; total: number }
export interface RequestJson {
  body: string; encoding: string; query: string; headers: [string, string][]; signature: string; signatureDetail: string;
  deliveries: { state: string; status: number | null; attempts: number; kind: string; nextAt: number | null }[];
}
export interface MonitorJson {
  id: string; state: string; stats: { checks: number; uptime: number; p50: number }; recent: { ok: boolean; reason: string | null }[];
  incidents: { startedAt: number; endedAt: number | null; reason: string }[];
}
