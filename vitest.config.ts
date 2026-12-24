import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

/** Stands in for the internet, so the tests never leave this machine. */
async function fakeInternet(request: Request): Promise<Response> {
  const url = new URL(request.url);
  switch (url.hostname) {
    case "echo.example.com":
      return Response.json({ method: request.method, headers: Object.fromEntries(request.headers), body: await request.text() });
    case "json.example.com":
      return Response.json({ data: { items: [{ id: 7 }] }, ok: true });
    case "broken.example.com":
      return new Response("nope", { status: 500 });
    case "redirect.example.com":
      return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } });
    case "large.example.com":
      return new Response("x".repeat(100_000));
    default:
      return new Response("unknown test host", { status: 599 });
  }
}

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.local.jsonc" },
        miniflare: { bindings: { TEST_MIGRATIONS: migrations }, outboundService: fakeInternet as never },
      }),
    ],
    test: { include: ["test/**/*.test.ts"], setupFiles: ["./test/setup.ts"] },
  };
});
