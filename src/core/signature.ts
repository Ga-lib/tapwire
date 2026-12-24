import type { HeaderPair } from "./http";

export const PROVIDERS = ["none", "github", "stripe", "shopify", "slack", "standard", "hmac"] as const;
export type Provider = (typeof PROVIDERS)[number];

export interface Verification {
  state: "off" | "valid" | "invalid" | "missing" | "expired";
  detail: string;
}

const encoder = new TextEncoder();
const TOLERANCE = 300;

function concat(...parts: (string | Uint8Array)[]): Uint8Array<ArrayBuffer> {
  const arrays = parts.map((part) => (typeof part === "string" ? encoder.encode(part) : part));
  const out = new Uint8Array(arrays.reduce((sum, a) => sum + a.byteLength, 0));
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.byteLength;
  }
  return out;
}

export function fromBase64(text: string): Uint8Array<ArrayBuffer> | null {
  try {
    return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

export function toBase64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}

export function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function fromHex(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^([0-9a-f]{2})+$/i.test(text)) return null;
  return Uint8Array.from(text.match(/../g)!, (pair) => parseInt(pair, 16));
}

function hmacKey(secret: string | Uint8Array<ArrayBuffer>) {
  const raw = typeof secret === "string" ? encoder.encode(secret) : secret;
  return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

async function hmac(secret: string | Uint8Array<ArrayBuffer>, message: Uint8Array<ArrayBuffer>) {
  return new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret), message));
}

/** Standard Webhooks secrets are base64 after an optional `whsec_` prefix. */
function standardSecret(secret: string): Uint8Array<ArrayBuffer> | string {
  const raw = secret.replace(/^whsec_/, "");
  const decoded = fromBase64(raw);
  return decoded?.byteLength ? decoded : raw;
}

/** `verify` compares in constant time. */
async function matches(secret: string | Uint8Array<ArrayBuffer>, message: Uint8Array<ArrayBuffer>, candidates: (Uint8Array<ArrayBuffer> | null)[]) {
  const key = await hmacKey(secret);
  for (const candidate of candidates) {
    if (candidate && (await crypto.subtle.verify("HMAC", key, candidate, message))) return true;
  }
  return false;
}

export async function verify(provider: Provider, secret: string, headers: HeaderPair[], body: Uint8Array, now = Date.now()): Promise<Verification> {
  if (provider === "none") return { state: "off", detail: "Signature checks are off for this endpoint." };
  if (!secret) return { state: "off", detail: "Add the signing secret to check signatures." };
  const lookup = new Map(headers.map(([name, value]) => [name.toLowerCase(), value]));
  const missing = (name: string): Verification => ({ state: "missing", detail: `The ${name} header is missing.` });
  const settle = (ok: boolean, timestamp?: string): Verification => {
    if (!ok) return { state: "invalid", detail: "The signature does not match. Check the secret, and that the body was not changed on the way." };
    if (timestamp !== undefined && !(Math.abs(now / 1000 - Number(timestamp)) <= TOLERANCE)) {
      return { state: "expired", detail: "The signature matches, but its timestamp is more than 5 minutes off." };
    }
    return { state: "valid", detail: "The signature matches." };
  };

  switch (provider) {
    case "github": {
      const value = lookup.get("x-hub-signature-256");
      if (!value) return missing("X-Hub-Signature-256");
      return settle(await matches(secret, concat(body), [fromHex(value.replace(/^sha256=/, ""))]));
    }
    case "stripe": {
      const value = lookup.get("stripe-signature");
      if (!value) return missing("Stripe-Signature");
      const pairs = value.split(",").map((part) => part.trim().split("=") as [string, string]);
      const timestamp = pairs.find(([k]) => k === "t")?.[1] ?? "";
      const candidates = pairs.filter(([k]) => k === "v1").map(([, v]) => fromHex(v ?? ""));
      return settle(await matches(secret, concat(`${timestamp}.`, body), candidates), timestamp);
    }
    case "shopify": {
      const value = lookup.get("x-shopify-hmac-sha256");
      if (!value) return missing("X-Shopify-Hmac-Sha256");
      return settle(await matches(secret, concat(body), [fromBase64(value)]));
    }
    case "slack": {
      const value = lookup.get("x-slack-signature");
      const timestamp = lookup.get("x-slack-request-timestamp");
      if (!value) return missing("X-Slack-Signature");
      if (!timestamp) return missing("X-Slack-Request-Timestamp");
      return settle(await matches(secret, concat(`v0:${timestamp}:`, body), [fromHex(value.replace(/^v0=/, ""))]), timestamp);
    }
    case "standard": {
      const id = lookup.get("webhook-id");
      const timestamp = lookup.get("webhook-timestamp");
      const value = lookup.get("webhook-signature");
      if (!id) return missing("webhook-id");
      if (!timestamp) return missing("webhook-timestamp");
      if (!value) return missing("webhook-signature");
      const candidates = value.split(" ").filter((v) => v.startsWith("v1,")).map((v) => fromBase64(v.slice(3)));
      return settle(await matches(standardSecret(secret), concat(`${id}.${timestamp}.`, body), candidates), timestamp);
    }
    case "hmac": {
      const value = lookup.get("x-signature");
      if (!value) return missing("X-Signature");
      return settle(await matches(secret, concat(body), [fromHex(value.replace(/^sha256=/, ""))]));
    }
  }
}

/** Builds the headers a provider would send. Used by the sample events. */
export async function sign(provider: Provider, secret: string, body: string, now = Date.now()): Promise<HeaderPair[]> {
  const bytes = concat(body);
  const timestamp = String(Math.floor(now / 1000));
  switch (provider) {
    case "none":
      return [];
    case "github":
      return [["x-hub-signature-256", `sha256=${toHex(await hmac(secret, bytes))}`]];
    case "stripe":
      return [["stripe-signature", `t=${timestamp},v1=${toHex(await hmac(secret, concat(`${timestamp}.`, bytes)))}`]];
    case "shopify":
      return [["x-shopify-hmac-sha256", toBase64(await hmac(secret, bytes))]];
    case "slack":
      return [
        ["x-slack-request-timestamp", timestamp],
        ["x-slack-signature", `v0=${toHex(await hmac(secret, concat(`v0:${timestamp}:`, bytes)))}`],
      ];
    case "standard": {
      const id = `msg_${crypto.randomUUID().replaceAll("-", "")}`;
      const signature = toBase64(await hmac(standardSecret(secret), concat(`${id}.${timestamp}.`, bytes)));
      return [["webhook-id", id], ["webhook-timestamp", timestamp], ["webhook-signature", `v1,${signature}`]];
    }
    case "hmac":
      return [["x-signature", `sha256=${toHex(await hmac(secret, bytes))}`]];
  }
}
