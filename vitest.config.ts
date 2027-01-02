import path from "path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  esbuild: { jsx: "automatic" },
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "client", "src") } },
  test: { include: ["tests/**/*.test.{ts,tsx}"], environment: "node", onConsoleLog: (line) => !line.includes('"event":') },
});
