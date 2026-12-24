import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: "web",
  plugins: [react()],
  build: { outDir: "../dist", emptyOutDir: true, assetsInlineLimit: 0 },
  server: { proxy: { "/api": { target: "http://localhost:8787", ws: true }, "/h": "http://localhost:8787", "/openapi.json": "http://localhost:8787" } },
});
