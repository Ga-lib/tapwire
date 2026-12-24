export interface CheckRow {
  monitor_id: string;
  at: number;
  ok: number;
  status: number | null;
  ms: number | null;
  reason: string | null;
}

/** Nearest-rank percentile of an ascending list. */
export function percentile(sorted: number[], p: number): number | null {
  return sorted.length ? sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]! : null;
}

/** Timings count only checks that got an answer, so timeouts do not hide in the speed figures. */
export function summarize(checks: Pick<CheckRow, "ok" | "ms" | "status">[]) {
  const times = checks.filter((c) => c.status !== null && c.ms !== null).map((c) => c.ms!).sort((a, b) => a - b);
  const passed = checks.filter((c) => c.ok).length;
  return {
    checks: checks.length,
    // Rounded down, so 99.99 never shows as 100.
    uptime: checks.length ? Math.floor((passed / checks.length) * 10_000) / 100 : null,
    p50: percentile(times, 50),
    p95: percentile(times, 95),
  };
}
