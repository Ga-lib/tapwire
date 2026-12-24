import { evaluate, type Assertion } from "./assertions";
import { send, type RequestSpec } from "./http";

export interface MonitorRow {
  id: string;
  workspace_id: string;
  name: string;
  request: string;
  assertions: string;
  interval_minutes: number;
  alert_url: string | null;
  is_public: number;
  state: "pending" | "up" | "down";
  failures: number;
  next_run_at: number;
  created_at: number;
}

/** One failure can be a blip, so a monitor goes down on the second in a row. */
const FAILURES_TO_GO_DOWN = 2;

export async function runMonitor(db: D1Database, monitor: MonitorRow, ownHost: string) {
  const result = await send(JSON.parse(monitor.request) as RequestSpec, ownHost);
  const failed = evaluate(JSON.parse(monitor.assertions) as Assertion[], result).filter((a) => !a.ok);
  const ok = failed.length === 0;
  const reason = ok ? null : failed.map((a) => a.message).join("; ").slice(0, 300);
  const at = Date.now();
  const failures = ok ? 0 : monitor.failures + 1;
  const state = ok ? "up" : failures >= FAILURES_TO_GO_DOWN || monitor.state === "down" ? "down" : monitor.state;

  const statements = [
    db.prepare("INSERT OR REPLACE INTO checks (monitor_id, at, ok, status, ms, reason) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(monitor.id, at, ok ? 1 : 0, result.status, result.ms, reason),
  ];
  if (state !== monitor.state || failures !== monitor.failures) {
    statements.push(db.prepare("UPDATE monitors SET state = ?, failures = ? WHERE id = ?").bind(state, failures, monitor.id));
  }
  const wentDown = state === "down" && monitor.state !== "down";
  const recovered = state === "up" && monitor.state === "down";
  if (wentDown) {
    statements.push(db.prepare("INSERT INTO incidents (id, monitor_id, started_at, reason) VALUES (?, ?, ?, ?)")
      .bind(crypto.randomUUID(), monitor.id, at, reason));
  }
  if (recovered) {
    statements.push(db.prepare("UPDATE incidents SET ended_at = ? WHERE monitor_id = ? AND ended_at IS NULL").bind(at, monitor.id));
  }
  await db.batch(statements);

  if (monitor.alert_url && (wentDown || recovered)) {
    const text = wentDown ? `${monitor.name} is down. ${reason}` : `${monitor.name} is back up.`;
    // `text` is what Slack reads and `content` is what Discord reads.
    await send({
      method: "POST",
      url: monitor.alert_url,
      headers: [["content-type", "application/json"]],
      body: JSON.stringify({ event: wentDown ? "monitor.down" : "monitor.up", monitor: { id: monitor.id, name: monitor.name }, reason, at, text, content: text }),
    }, ownHost);
  }
  return { at, ok, status: result.status, ms: result.ms, reason, state };
}
