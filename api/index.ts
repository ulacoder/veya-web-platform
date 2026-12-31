// Entry point on Vercel: vercel.json sends every /api request here. There is no lasting process on Vercel, so a request
// that puts a photo into the queue also keeps the function alive until the AI has answered (300 s at most).
import { waitUntil } from "@vercel/functions";
import { createAiClient } from "../server/ai.js";
import { createApp } from "../server/app.js";
import { readConfig } from "../server/config.js";
import { processNext } from "../server/queue.js";

const config = readConfig();
const { pool, images, aiUrl, aiParallel } = config;
const tools = pool && images ? { pool, images, ai: createAiClient(aiUrl), parallel: aiParallel } : null;

export default createApp(config, () => {
  if (tools) waitUntil(processNext(tools).catch((error: Error) => console.error(JSON.stringify({ event: "worker_error", message: error.message }))));
});
