import { toBase64, toHex } from "../core/signature";

const ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789"; // 32 characters, so every byte maps evenly

export function randomId(length = 20): string {
  return [...crypto.getRandomValues(new Uint8Array(length))].map((b) => ALPHABET[b % 32]).join("");
}

export function newKey(): string {
  const secret = toBase64(crypto.getRandomValues(new Uint8Array(24))).replaceAll("+", "-").replaceAll("/", "_");
  return `tw_${secret}`;
}

export async function hashKey(key: string): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key))));
}
