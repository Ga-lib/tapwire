import { WorkerEntrypoint } from "cloudflare:workers";
import { runMonitor, type MonitorRow } from "../core/monitor";
import { deleteWorkspace } from "../core/workspace";
import type { EngineEnv } from "./endpoint";

export { EndpointRoom } from "./endpoint";

interface LimiterEnv extends EngineEnv {
  LIMIT_API: RateLimit;
  LIMIT_SEND: RateLimit;
  LIMIT_SIGNUP: RateLimit;
}

export type Bucket = "api" | "send" | "signup";

/** Private calls from the app. Pages cannot hold a rate limiter itself. */
export class Engine extends WorkerEntrypoint<LimiterEnv> {
  async allow(bucket: Bucket, key: string): Promise<boolean> {
    const limiter = { api: this.env.LIMIT_API, send: this.env.LIMIT_SEND, signup: this.env.LIMIT_SIGNUP }[bucket];
    return (await limiter.limit({ key })).success;
  }
}

const DAY = 86_400_000;
const PER_TICK = 40;

export async function runDueMonitors(env: EngineEnv, now: number) {
  // Moving next_run_at in the same statement stops an overlapping tick from taking the same monitors.
  const { results } = await env.DB.prepare(
    `UPDATE monitors SET next_run_at = ?1 + interval_minutes * 60000
     WHERE id IN (SELECT id FROM monitors WHERE next_run_at <= ?1 ORDER BY next_run_at LIMIT ?2) RETURNING *`,
  ).bind(now, PER_TICK).all<MonitorRow>();
  const waiting = [...results];
  // Six at a time: a Worker can hold six open connections.
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let monitor = waiting.shift(); monitor; monitor = waiting.shift()) {
      try {
        await runMonitor(env.DB, monitor, env.APP_HOST);
      } catch (error) {
        console.error(JSON.stringify({ event: "monitor_failed", monitor: monitor.id, error: String(error) }));
      }
    }
  }));
  return results.length;
}

export async function cleanUp(env: EngineEnv, now: number) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM checks WHERE monitor_id IN (SELECT id FROM monitors) AND at < ?").bind(now - 7 * DAY),
    env.DB.prepare("DELETE FROM incidents WHERE ended_at < ?").bind(now - 90 * DAY),
  ]);
  const { results } = await env.DB.prepare("SELECT id FROM workspaces WHERE pinned = 0 AND last_seen_at < ? LIMIT 20").bind(now - 30 * DAY).all<{ id: string }>();
  for (const { id } of results) await deleteWorkspace(env, id);
}

export default {
  async scheduled(controller, env, ctx) {
    if (controller.cron === "17 3 * * *") ctx.waitUntil(cleanUp(env, controller.scheduledTime));
    else ctx.waitUntil(runDueMonitors(env, controller.scheduledTime));
  },
} satisfies ExportedHandler<EngineEnv>;
