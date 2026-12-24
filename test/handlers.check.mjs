// Runs the Node.js and Python code that the interface offers, against signatures made by Tapwire itself.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const dir = mkdtempSync(join(tmpdir(), "tapwire-"));
try {
  await build({ stdin: { contents: 'export * from "./src/core/signature"; export * from "./web/src/handlers";', resolveDir: process.cwd() }, bundle: true, format: "esm", platform: "node", outfile: join(dir, "lib.mjs"), logLevel: "error" });
  const { handlerCode, sign } = await import(pathToFileURL(join(dir, "lib.mjs")));
  const body = '{"name":"নাদিয়া","total":1850}';
  for (const provider of ["github", "stripe", "shopify", "slack", "standard", "hmac"]) {
    const secret = provider === "standard" ? "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw" : "top secret";
    const fresh = await sign(provider, secret, body);
    const old = await sign(provider, secret, body, Date.now() - 600_000);
    const timed = ["stripe", "slack", "standard"].includes(provider);
    const cases = [
      [body, fresh, secret, true], [`${body} `, fresh, secret, false], [body, fresh, provider === "standard" ? "whsec_AAAA" : "wrong", false],
      [body, [], secret, false], [body, old, secret, !timed], [body, fresh.map(([n]) => [n, "x=é,"]), secret, false],
    ];
    const file = join(dir, `${provider}.mjs`);
    writeFileSync(file, handlerCode(provider, "node"));
    const { isGenuine } = await import(pathToFileURL(file));
    cases.forEach(([text, headers, key, expected], i) => assert.equal(isGenuine(Buffer.from(text), Object.fromEntries(headers), key), expected, `node ${provider} case ${i}`));

    // Flask and Django look headers up without regard to case, so the test does too.
    const program = `${handlerCode(provider, "python")}\nimport json, sys\nclass H(dict):\n    def get(self, k, d=None): return dict.get(self, k.lower(), d)\nprint(json.dumps([is_genuine(b.encode(), H(h), s) for b, h, s, _ in json.load(sys.stdin)]))`;
    const run = spawnSync("python3", ["-c", program], { input: JSON.stringify(cases.map(([b, h, s, e]) => [b, Object.fromEntries(h), s, e])), encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout), cases.map((c) => c[3]), `python ${provider}`);
    console.log(`ok  ${provider}`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
