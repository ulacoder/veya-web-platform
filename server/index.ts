import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { appFromEnvironment } from "./config.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const site = process.env.NODE_ENV === "production" ? path.resolve(here, "public") : path.resolve(here, "..", "dist", "public");

const app = appFromEnvironment();
app.use(express.static(site));
app.get("*", (_req, res) => { res.sendFile(path.join(site, "index.html")); });

const port = Number(process.env.PORT) || 3000;
const server = app.listen(port, () => console.log(`VEYA is running on http://localhost:${port}/`));
process.on("SIGTERM", () => server.close(() => process.exit(0)));
