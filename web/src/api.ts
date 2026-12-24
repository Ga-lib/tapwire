import type { z } from "zod";
import type * as S from "../../src/api/schemas";

export type Workspace = z.infer<typeof S.Workspace>;
export type Endpoint = z.infer<typeof S.Endpoint>;
export type EndpointDetail = z.infer<typeof S.EndpointDetail>;
export type Captured = z.infer<typeof S.Captured>;
export type CapturedDetail = z.infer<typeof S.CapturedDetail>;
export type CapturedPage = z.infer<typeof S.CapturedPage>;
export type Delivery = z.infer<typeof S.DeliveryBody>;
export type Assertion = z.infer<typeof S.AssertionBody>;
export type RequestSpec = z.infer<typeof S.RequestSpecBody>;
export type SendResult = z.infer<typeof S.SendResult>;
export type Monitor = z.infer<typeof S.Monitor>;
export type MonitorDetail = z.infer<typeof S.MonitorDetail>;
export type MonitorInput = z.infer<typeof S.MonitorInput>;
export type StatusPage = z.infer<typeof S.StatusPage>;
export type Provider = EndpointDetail["provider"];

const KEY = "tapwire.key";
let memory: string | null = null;

export function savedKey(): string | null {
  try {
    return localStorage.getItem(KEY) ?? memory;
  } catch {
    return memory;
  }
}

export function saveKey(key: string | null) {
  memory = key;
  try {
    if (key) localStorage.setItem(KEY, key);
    else localStorage.removeItem(KEY);
  } catch {
    // Private windows can block storage. The key then lasts until the tab closes.
  }
}

export class ApiFailure extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export async function api<T = void>(method: string, path: string, body?: unknown, key = savedKey()): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method,
      headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiFailure(0, "Tapwire could not be reached. Check your connection and try again.");
  }
  if (response.status === 204) return undefined as T;
  const data = (await response.json().catch(() => null)) as (T & { error?: { message: string } }) | null;
  if (!response.ok || data === null) throw new ApiFailure(response.status, data?.error?.message ?? "Something went wrong. Try again.");
  return data;
}

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : "Something went wrong. Try again.");
