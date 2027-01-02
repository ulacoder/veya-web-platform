// Takes photos from the queue and asks the AI about them, all day long.
import { createAiClient } from "./ai.js";
import { readConfig } from "./config.js";
import { cleanUp, processNext } from "./queue.js";
import { beat } from "./watch.js";

const { pool, images, aiUrl, aiParallel } = readConfig();
if (!pool || !images) throw new Error("The worker needs DATABASE_URL and a place for images.");
const tools = { pool, images, ai: createAiClient(aiUrl), parallel: aiParallel };

const DAY = 86_400_000;
let stopping = false;
let cleanedAt = 0;
process.on("SIGTERM", () => { stopping = true; });
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

setInterval(() => void beat(pool).catch(() => undefined), 60_000).unref(); // also during a long answer of the AI
void beat(pool).catch(() => undefined);
console.log(`The worker sends photos to ${aiUrl}`);
while (!stopping) {
  try {
    if (Date.now() - cleanedAt > DAY) { cleanedAt = Date.now(); await cleanUp(pool, images); }
    if (!(await processNext(tools))) await pause(2_000);
  } catch (error) {
    console.error(JSON.stringify({ event: "worker_error", message: (error as Error).message })); // the database restarts, for example
    await pause(5_000);
  }
}
await pool.end();
