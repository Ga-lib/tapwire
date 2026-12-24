import type { HeaderPair } from "./http";

/** Headers in which senders put an ID that stays the same when they send an event again. */
const ID_HEADERS = ["webhook-id", "x-github-delivery", "x-shopify-event-id", "x-shopify-webhook-id", "idempotency-key", "x-event-id"];

/** Finds what identifies the event itself, or null when the sender gives no ID. */
export function eventKey(headers: HeaderPair[], body: string): string | null {
  const lookup = new Map(headers.map(([name, value]) => [name.toLowerCase(), value]));
  for (const name of ID_HEADERS) {
    const value = lookup.get(name);
    if (value) return `${name}:${value}`.slice(0, 200);
  }
  // Stripe and Slack put the ID in the body.
  const field = lookup.has("stripe-signature") ? "id" : lookup.has("x-slack-signature") ? "event_id" : null;
  if (!field) return null;
  try {
    const value = (JSON.parse(body) as Record<string, unknown> | null)?.[field];
    return typeof value === "string" && value ? `${field}:${value}`.slice(0, 200) : null;
  } catch {
    return null;
  }
}
