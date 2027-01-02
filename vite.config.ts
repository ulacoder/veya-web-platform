import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/** Writes /offline.js with the names of everything the page needs to open without a connection. */
const offline = (): Plugin => ({
  name: "offline",
  apply: "build",
  generateBundle(_options, bundle) {
    const files = ["/", "/manifest.webmanifest", ...readdirSync(path.resolve(import.meta.dirname, "client/public/brand")).map((name) => `/brand/${name}`), ...Object.keys(bundle).filter((name) => name.startsWith("assets/")).sort().map((name) => `/${name}`)];
    const source = readFileSync(path.resolve(import.meta.dirname, "client/offline.js"), "utf8").replace("const FILES = [];", `const FILES = ${JSON.stringify(files)};`);
    this.emitFile({ type: "asset", fileName: "offline.js", source });
  },
});

export default defineConfig({
  root: path.resolve(import.meta.dirname, "client"),
  envDir: import.meta.dirname,
  plugins: [react(), tailwindcss(), offline()],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "client/src") } },
  build: { outDir: path.resolve(import.meta.dirname, "dist/public"), emptyOutDir: true },
  server: { port: 3000, host: true, proxy: { "/api": { target: "http://localhost:3001", changeOrigin: false } } }, // the API: pnpm dev:api
});
