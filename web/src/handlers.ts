import type { Provider } from "./api";

type Signed = Exclude<Provider, "none">;

const NODE_HEAD = `import { createHmac, timingSafeEqual } from "node:crypto";

// Pass the raw body, before any JSON parsing. Header names are lower case in Node.
export function isGenuine(rawBody, headers, secret) {`;
const NODE_SAME = `  const a = Buffer.from(expected);
  const b = Buffer.from(received);
  return a.length === b.length && timingSafeEqual(a, b);
}`;
const NODE_FRESH = `  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false; // Older than 5 minutes`;

const node: Record<Signed, string> = {
  github: `  const received = headers["x-hub-signature-256"] ?? "";
  const expected = "sha256=" + createHmac("sha256", secret).update(rawBody).digest("hex");
${NODE_SAME}`,
  hmac: `  const received = (headers["x-signature"] ?? "").replace(/^sha256=/, "");
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
${NODE_SAME}`,
  shopify: `  const received = headers["x-shopify-hmac-sha256"] ?? "";
  const expected = createHmac("sha256", secret).update(rawBody).digest("base64");
${NODE_SAME}`,
  stripe: `  const parts = (headers["stripe-signature"] ?? "").split(",").map((part) => part.split("="));
  const timestamp = parts.find(([key]) => key === "t")?.[1] ?? "";
${NODE_FRESH}
  const expected = createHmac("sha256", secret).update(timestamp + ".").update(rawBody).digest("hex");
  // Stripe sends more than one v1 while a secret is being replaced.
  return parts.some(([key, value]) => key === "v1" && value?.length === expected.length
    && timingSafeEqual(Buffer.from(value), Buffer.from(expected)));
}`,
  slack: `  const received = headers["x-slack-signature"] ?? "";
  const timestamp = headers["x-slack-request-timestamp"] ?? "";
${NODE_FRESH}
  const expected = "v0=" + createHmac("sha256", secret).update("v0:" + timestamp + ":").update(rawBody).digest("hex");
${NODE_SAME}`,
  standard: `  const timestamp = headers["webhook-timestamp"] ?? "";
${NODE_FRESH}
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key)
    .update(headers["webhook-id"] + "." + timestamp + ".").update(rawBody).digest("base64");
  return (headers["webhook-signature"] ?? "").split(" ").some((item) => {
    const value = item.replace(/^v1,/, "");
    return value.length === expected.length && timingSafeEqual(Buffer.from(value), Buffer.from(expected));
  });
}`,
};

const PY_FRESH = `    if not timestamp.isdigit() or abs(time.time() - int(timestamp)) > 300:
        return False  # Older than 5 minutes`;
const python: Record<Signed, string> = {
  github: `    received = headers.get("X-Hub-Signature-256", "")
    expected = "sha256=" + hmac.new(secret.encode(), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected.encode(), received.encode())`,
  hmac: `    received = headers.get("X-Signature", "").removeprefix("sha256=")
    expected = hmac.new(secret.encode(), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected.encode(), received.encode())`,
  shopify: `    received = headers.get("X-Shopify-Hmac-Sha256", "")
    expected = base64.b64encode(hmac.new(secret.encode(), raw_body, hashlib.sha256).digest())
    return hmac.compare_digest(expected, received.encode())`,
  stripe: `    parts = [part.split("=", 1) for part in headers.get("Stripe-Signature", "").split(",") if "=" in part]
    timestamp = next((value for key, value in parts if key == "t"), "")
${PY_FRESH}
    expected = hmac.new(secret.encode(), timestamp.encode() + b"." + raw_body, hashlib.sha256).hexdigest()
    # Stripe sends more than one v1 while a secret is being replaced.
    return any(key == "v1" and hmac.compare_digest(value.encode(), expected.encode()) for key, value in parts)`,
  slack: `    received = headers.get("X-Slack-Signature", "")
    timestamp = headers.get("X-Slack-Request-Timestamp", "")
${PY_FRESH}
    message = b"v0:" + timestamp.encode() + b":" + raw_body
    expected = "v0=" + hmac.new(secret.encode(), message, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected.encode(), received.encode())`,
  standard: `    timestamp = headers.get("webhook-timestamp", "")
${PY_FRESH}
    key = base64.b64decode(secret.removeprefix("whsec_"))
    message = f"{headers.get('webhook-id', '')}.{timestamp}.".encode() + raw_body
    expected = b"v1," + base64.b64encode(hmac.new(key, message, hashlib.sha256).digest())
    received = headers.get("webhook-signature", "").split(" ")
    return any(hmac.compare_digest(item.encode(), expected) for item in received)`,
};

/** Code for the reader's own server that makes the same check as Tapwire. */
export function handlerCode(provider: Signed, language: "node" | "python"): string {
  if (language === "node") return `${NODE_HEAD}\n${node[provider]}`;
  const body = python[provider];
  const imports = [body.includes("base64.") && "import base64", "import hashlib", "import hmac", body.includes("time.") && "import time"].filter(Boolean).join("\n");
  return `${imports}\n\n\n# raw_body is bytes, before any JSON parsing. In Flask that is request.get_data().\ndef is_genuine(raw_body, headers, secret):\n${body}`;
}
