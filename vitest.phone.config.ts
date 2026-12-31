import { defineConfig } from "vitest/config";

// Slow checks in a real browser: `pnpm test:phone` (needs Google Chrome).
export default defineConfig({ test: { include: ["tests/phone/*.phone.ts"], testTimeout: 60_000, hookTimeout: 60_000 } });
