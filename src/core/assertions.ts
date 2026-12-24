import type { HttpResult } from "./http";

export type Assertion =
  | { type: "status"; equals: number }
  | { type: "latency"; below: number }
  | { type: "header"; name: string; contains: string }
  | { type: "body"; contains: string }
  | { type: "json"; path: string; equals: string };

export interface AssertionResult {
  ok: boolean;
  message: string;
}

/** Reads `data.items[0].id` style paths. */
export function readPath(value: unknown, path: string): unknown {
  let current = value;
  for (const key of path.replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean)) {
    if (current === null || typeof current !== "object" || !Object.hasOwn(current, key)) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function show(value: unknown): string {
  if (value === undefined) return "nothing";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
}

function evaluateOne(assertion: Assertion, result: HttpResult): AssertionResult {
  switch (assertion.type) {
    case "status":
      return { ok: result.status === assertion.equals, message: `Status is ${assertion.equals} (got ${result.status})` };
    case "latency":
      return { ok: result.ms < assertion.below, message: `Answers in under ${assertion.below} ms (took ${result.ms} ms)` };
    case "header": {
      const value = result.headers.find(([name]) => name.toLowerCase() === assertion.name.toLowerCase())?.[1];
      return {
        ok: value !== undefined && value.toLowerCase().includes(assertion.contains.toLowerCase()),
        message: `Header ${assertion.name} contains "${assertion.contains}" (got ${show(value)})`,
      };
    }
    case "body":
      return { ok: result.body.includes(assertion.contains), message: `Body contains "${assertion.contains}"` };
    case "json": {
      let actual: unknown;
      try {
        actual = readPath(JSON.parse(result.body), assertion.path);
      } catch {
        return { ok: false, message: `${assertion.path} equals ${assertion.equals} (the response is not valid JSON)` };
      }
      const text = typeof actual === "string" ? actual : JSON.stringify(actual);
      return { ok: text === assertion.equals, message: `${assertion.path} equals ${assertion.equals} (got ${show(actual)})` };
    }
  }
}

/** With no assertions, any 2xx or 3xx answer passes. */
export function evaluate(assertions: Assertion[], result: HttpResult): AssertionResult[] {
  if (result.error) return [{ ok: false, message: result.error }];
  if (assertions.length === 0) {
    const status = result.status ?? 0;
    return [{ ok: status >= 200 && status < 400, message: `Status is 2xx or 3xx (got ${result.status})` }];
  }
  return assertions.map((assertion) => evaluateOne(assertion, result));
}
