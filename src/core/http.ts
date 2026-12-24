import { blockedReason } from "./guard";

export type HeaderPair = [name: string, value: string];

export interface RequestSpec {
  method: string;
  url: string;
  headers: HeaderPair[];
  body?: string | undefined;
}

export interface HttpResult {
  status: number | null;
  ms: number;
  headers: HeaderPair[];
  body: string;
  size: number;
  truncated: boolean;
  error: string | null;
}

export const MAX_RESPONSE = 64 * 1024;
const TIMEOUT = 10_000;
const NOT_FORWARDED = /^(host|connection|content-length|transfer-encoding|keep-alive|upgrade|te|trailer|proxy-.*|cf-.*|x-forwarded-.*|x-real-ip|true-client-ip|cdn-loop|expect)$/i;

export function forwardable(headers: HeaderPair[]): HeaderPair[] {
  return headers.filter(([name]) => !NOT_FORWARDED.test(name));
}

/** Reads at most `limit` bytes. `over` is true when the stream held more. */
export async function readLimited(stream: ReadableStream<Uint8Array> | null, limit: number) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  let over = false;
  if (stream) {
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.byteLength > limit) {
        chunks.push(value.subarray(0, limit - size));
        size = limit;
        over = true;
        await reader.cancel();
        break;
      }
      chunks.push(value);
      size += value.byteLength;
    }
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes, over };
}

/** Sends one request. Network problems are returned as `error`, never thrown. */
export async function send(spec: Omit<RequestSpec, "body"> & { body?: string | Uint8Array | undefined }, ownHost: string): Promise<HttpResult> {
  const failed = (error: string, ms = 0): HttpResult => ({
    status: null, ms, headers: [], body: "", size: 0, truncated: false, error,
  });
  const blocked = blockedReason(spec.url, ownHost);
  if (blocked) return failed(blocked);

  const started = Date.now();
  try {
    const headers = new Headers(forwardable(spec.headers));
    if (!headers.has("user-agent")) headers.set("user-agent", "Tapwire/1.0 (+https://github.com/Ga-lib/tapwire)");
    const hasBody = spec.body !== undefined && spec.body.length > 0 && !["GET", "HEAD"].includes(spec.method);
    const response = await fetch(spec.url, {
      method: spec.method,
      headers,
      ...(hasBody ? { body: spec.body as BodyInit } : {}),
      // A redirect could lead to an address that the check above would refuse.
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT),
    });
    const { bytes, over } = await readLimited(response.body, MAX_RESPONSE);
    return {
      status: response.status,
      ms: Date.now() - started,
      headers: [...response.headers],
      body: new TextDecoder().decode(bytes),
      size: bytes.byteLength,
      truncated: over,
      error: null,
    };
  } catch (cause) {
    const ms = Date.now() - started;
    const timedOut = cause instanceof Error && cause.name === "TimeoutError";
    return failed(timedOut ? "No answer within 10 seconds." : "The connection failed. Check the host name and that the server is up.", ms);
  }
}
