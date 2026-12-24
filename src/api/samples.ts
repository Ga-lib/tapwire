import type { HeaderPair } from "../core/http";
import type { Provider } from "../core/signature";

interface Sample {
  headers: HeaderPair[];
  body: unknown;
}

const now = () => Math.floor(Date.now() / 1000);

/** Shortened versions of real events, with made-up people and shops. */
const SAMPLES: Record<Provider, () => Sample> = {
  none: () => ({
    headers: [],
    body: { event: "order.created", id: crypto.randomUUID(), order: { number: 1042, total: 1850, currency: "BDT", city: "Dhaka" } },
  }),
  hmac: () => ({
    headers: [["x-event", "invoice.paid"]],
    body: { event: "invoice.paid", invoice: { number: "INV-2026-118", total: 24500, currency: "BDT" } },
  }),
  github: () => ({
    headers: [["x-github-event", "push"], ["x-github-delivery", crypto.randomUUID()], ["user-agent", "GitHub-Hookshot/sample"]],
    body: {
      ref: "refs/heads/main",
      repository: { full_name: "acme/checkout", private: true },
      pusher: { name: "nadia" },
      head_commit: { id: "7f3c1e9", message: "Retry failed card payments", added: [], modified: ["src/payments.ts"] },
    },
  }),
  stripe: () => ({
    headers: [["user-agent", "Stripe/1.0 (+https://stripe.com/docs/webhooks)"]],
    body: {
      id: `evt_${crypto.randomUUID().slice(0, 8)}`,
      object: "event",
      type: "payment_intent.succeeded",
      created: now(),
      livemode: false,
      data: { object: { id: "pi_sample", amount: 4200, currency: "usd", status: "succeeded" } },
    },
  }),
  shopify: () => ({
    headers: [["x-shopify-topic", "orders/create"], ["x-shopify-shop-domain", "sample-shop.myshopify.com"]],
    body: { id: 820982911946154, name: "#1001", total_price: "59.00", currency: "USD", line_items: [{ title: "Canvas tote", quantity: 2 }] },
  }),
  slack: () => ({
    headers: [["user-agent", "Slackbot 1.0 (+https://api.slack.com/robots)"]],
    body: { type: "event_callback", team_id: "T0SAMPLE", event: { type: "app_mention", user: "U0SAMPLE", text: "deploy status?", channel: "C0SAMPLE" }, event_time: now() },
  }),
  standard: () => ({
    headers: [],
    body: { type: "contact.updated", timestamp: new Date().toISOString(), data: { id: "contact_sample", email: "rafi@example.com" } },
  }),
};

export function sampleFor(provider: Provider): { headers: HeaderPair[]; body: string } {
  const sample = SAMPLES[provider]();
  return { headers: [["content-type", "application/json"], ...sample.headers], body: JSON.stringify(sample.body) };
}
