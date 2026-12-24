import { z } from "@hono/zod-openapi";
import { PROVIDERS } from "../core/signature";

export const ErrorBody = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
}).openapi("Error");

const header = z.tuple([
  z.string().regex(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,100}$/, "This is not a valid header name."),
  z.string().max(4000).regex(/^[^\r\n\0]*$/, "Header values cannot contain line breaks."),
]);

const name = z.string().trim().min(1, "Give it a name.").max(60);
const url = z.string().trim().min(1, "Enter a URL.").max(2000);

export const RequestSpecBody = z.object({
  method: z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]).default("GET"),
  url,
  headers: z.array(header).max(30).default([]),
  body: z.string().max(65_536).optional(),
}).openapi("RequestSpec");

export const AssertionBody = z.discriminatedUnion("type", [
  z.object({ type: z.literal("status"), equals: z.int().min(100).max(599) }),
  z.object({ type: z.literal("latency"), below: z.int().min(1).max(10_000) }),
  z.object({ type: z.literal("header"), name: z.string().min(1).max(100), contains: z.string().max(200) }),
  z.object({ type: z.literal("body"), contains: z.string().min(1).max(200) }),
  z.object({ type: z.literal("json"), path: z.string().min(1).max(200), equals: z.string().max(200) }),
]).openapi("Assertion");

const assertions = z.array(AssertionBody).max(10).default([]);

export const SendBody = z.object({ request: RequestSpecBody, assertions }).openapi("SendInput");

export const SendResult = z.object({
  status: z.number().nullable(),
  ms: z.number(),
  headers: z.array(z.tuple([z.string(), z.string()])),
  body: z.string(),
  size: z.number(),
  truncated: z.boolean(),
  error: z.string().nullable(),
  passed: z.boolean(),
  results: z.array(z.object({ ok: z.boolean(), message: z.string() })),
}).openapi("SendResult");

export const Workspace = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string().nullable(),
  createdAt: z.number(),
}).openapi("Workspace");

export const WorkspaceChange = z.object({
  name: name.optional(),
  slug: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/, "Use 3 to 40 small letters, numbers and dashes.").nullable().optional(),
}).openapi("WorkspaceChange");

const reply = z.object({
  status: z.int().min(200).max(599),
  // HTML is left out on purpose: a webhook URL must not become a web page.
  contentType: z.enum(["application/json", "text/plain"]),
  body: z.string().max(4000),
  delayMs: z.int().min(0).max(10_000),
});

const endpointSettings = {
  provider: z.enum(PROVIDERS),
  secret: z.string().max(500).openapi({ description: "Signing secret. It can be set but never read back." }),
  rejectInvalid: z.boolean().openapi({ description: "Answer 401 when the signature check fails." }),
  reply,
  forwardUrl: url.nullable(),
};

export const EndpointCreate = z.object({ name, ...z.object(endpointSettings).partial().shape }).openapi("EndpointCreate");
export const EndpointChange = z.object({ name, ...endpointSettings }).partial().openapi("EndpointChange");

export const Endpoint = z.object({
  id: z.string(),
  name: z.string(),
  url: z.string(),
  createdAt: z.number(),
}).openapi("Endpoint");

export const EndpointDetail = Endpoint.extend({
  provider: z.enum(PROVIDERS),
  hasSecret: z.boolean(),
  rejectInvalid: z.boolean(),
  reply,
  forwardUrl: z.string().nullable(),
}).openapi("EndpointDetail");

const signature = z.enum(["off", "valid", "invalid", "missing", "expired"]);

export const Captured = z.object({
  id: z.string(),
  seq: z.number(),
  at: z.number(),
  method: z.string(),
  path: z.string(),
  size: z.number(),
  contentType: z.string(),
  signature,
  repeatOf: z.number().nullable().openapi({ description: "The seq of the first request with the same event ID, when the sender sent it again." }),
}).openapi("CapturedSummary");

export const DeliveryBody = z.object({
  id: z.string(),
  requestId: z.string(),
  target: z.string(),
  kind: z.enum(["forward", "replay"]),
  state: z.enum(["pending", "delivered", "failed"]),
  attempts: z.number(),
  status: z.number().nullable(),
  ms: z.number().nullable(),
  error: z.string().nullable(),
  nextAt: z.number().nullable(),
  createdAt: z.number(),
}).openapi("Delivery");

export const CapturedDetail = Captured.extend({
  query: z.string(),
  headers: z.array(z.tuple([z.string(), z.string()])),
  body: z.string(),
  encoding: z.enum(["text", "base64"]),
  signatureDetail: z.string(),
  deliveries: z.array(DeliveryBody),
}).openapi("CapturedRequest");

export const Shared = CapturedDetail.omit({ deliveries: true, seq: true, repeatOf: true }).extend({ expiresAt: z.number() }).openapi("SharedRequest");

export const ShareLink = z.object({ url: z.string(), expiresAt: z.number() }).openapi("ShareLink");

export const CapturedPage = z.object({
  requests: z.array(Captured),
  next: z.number().nullable().openapi({ description: "Pass as `before` to get the next page." }),
  total: z.number(),
}).openapi("CapturedPage");

export const CapturedQuery = z.object({
  q: z.string().max(100).optional().openapi({ description: "Text to find in the path, query, headers or body." }),
  method: z.string().max(10).optional(),
  signature: signature.optional(),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const ReplayBody = z.object({ url }).openapi("ReplayInput");

export const MonitorInput = z.object({
  name,
  request: RequestSpecBody,
  assertions,
  intervalMinutes: z.union([z.literal(5), z.literal(15), z.literal(60)]).default(5),
  alertUrl: url.nullable().default(null),
  public: z.boolean().default(false),
}).openapi("MonitorInput");

export const Check = z.object({
  at: z.number(),
  ok: z.boolean(),
  status: z.number().nullable(),
  ms: z.number().nullable(),
  reason: z.string().nullable(),
}).openapi("Check");

const stats = z.object({
  checks: z.number(),
  uptime: z.number().nullable().openapi({ description: "Percent of passed checks." }),
  p50: z.number().nullable(),
  p95: z.number().nullable(),
}).openapi("Stats");

export const Monitor = z.object({
  id: z.string(),
  name: z.string(),
  state: z.enum(["pending", "up", "down"]),
  request: RequestSpecBody,
  assertions: z.array(AssertionBody),
  intervalMinutes: z.number(),
  alertUrl: z.string().nullable(),
  public: z.boolean(),
  stats,
  recent: z.array(Check).openapi({ description: "Checks from the last 24 hours, oldest first." }),
}).openapi("Monitor");

export const Incident = z.object({
  startedAt: z.number(),
  endedAt: z.number().nullable(),
  reason: z.string(),
}).openapi("Incident");

export const MonitorDetail = Monitor.extend({ week: stats, incidents: z.array(Incident) }).openapi("MonitorDetail");

export const StatusPage = z.object({
  name: z.string(),
  updatedAt: z.number(),
  monitors: z.array(z.object({
    name: z.string(),
    state: z.enum(["pending", "up", "down"]),
    stats,
    recent: z.array(z.object({ at: z.number(), ok: z.boolean(), ms: z.number().nullable() })),
  })),
}).openapi("StatusPage");
