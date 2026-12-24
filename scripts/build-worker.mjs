import { execSync } from "node:child_process";
import { build } from "esbuild";

// Cloudflare Pages sets this during a build. The live check uses it to wait for the right version.
const version = process.env.CF_PAGES_COMMIT_SHA ?? execSync("git rev-parse HEAD").toString().trim();

await build({
  entryPoints: ["src/pages.ts"],
  outfile: "dist/_worker.js",
  bundle: true,
  minify: true,
  format: "esm",
  target: "es2023",
  define: { BUILD_VERSION: JSON.stringify(version) },
});
