// The web server: the site and the API. The analyses run in a separate process, see worker.ts.
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { createApp } from "./app.js";
import { readConfig } from "./config.js";
import { createAlarm, createWatch, findProblems } from "./watch.js";

const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), process.env.NODE_ENV === "production" ? "public" : "../dist/public");
const config = readConfig();
const app = createApp(config);
app.use(express.static(site));
app.get("*", (_req, res) => { res.sendFile(path.join(site, "index.html")); });

const port = Number(process.env.PORT) || 3000;
const server = app.listen(port, () => console.log(`Veya is running on http://localhost:${port}/`));

const { pool, imagesDir, watchBackups: backups } = config;
if (pool) {
  const look = createWatch(() => findProblems({ pool, imagesDir, backups }), createAlarm(config.alerts, config.mailer.send));
  setInterval(() => void look().catch((error: Error) => console.error(JSON.stringify({ event: "watch_failed", message: error.message }))), 60_000).unref();
}
process.on("SIGTERM", () => server.close(() => process.exit(0)));
