import { randomUUID } from "node:crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import { accountRoutes } from "./accounts.js";
import { createAiClient } from "./ai.js";
import { clinicRoutes } from "./clinic.js";
import type { Config } from "./config.js";
import { rowSecurityWorks } from "./db.js";
import { HttpError, route, SECURITY_HEADERS } from "./http.js";
import { SCHEMA_VERSION } from "./migrate.js";
import { patientRoutes } from "./patients.js";
import { screeningRoutes, type Nudge } from "./screenings.js";
import { createSessions } from "./session.js";

type DatabaseState = "off" | "ok" | "down" | "outdated" | "unsafe";

export function createApp(config: Config, nudge: Nudge = () => undefined) {
  const { pool, images } = config;
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.trustProxy ? 1 : false);
  app.use((_req, res, next) => { res.set(SECURITY_HEADERS); next(); });
  const api = express.Router();
  app.use("/api", api);

  let checked = false;
  const databaseState = async (): Promise<DatabaseState> => {
    if (!pool || !images) return "off";
    try {
      if (checked) { await pool.query("SELECT 1"); return "ok"; }
      const { rows } = await pool.query("SELECT max(id) AS version FROM veya.schema_migrations");
      if ((rows[0].version ?? 0) < SCHEMA_VERSION) return "outdated";
      if (!(await rowSecurityWorks(pool))) return "unsafe";
      checked = true;
      return "ok";
    } catch (error) {
      const { code, message } = error as Error & { code?: string };
      console.error(JSON.stringify({ event: "database", code, message }));
      return code === "42P01" || code === "3F000" ? "outdated" : "down"; // no such table or schema
    }
  };

  // One line per request. The path without the query: a search holds a patient's name.
  api.use((req, res, next) => {
    const started = Date.now();
    res.locals.requestId = randomUUID();
    res.set({ "Cache-Control": "no-store", "X-Request-Id": res.locals.requestId });
    res.on("finish", () => { if (req.path !== "/status") console.log(JSON.stringify({ event: "request", id: res.locals.requestId, method: req.method, path: req.path, status: res.statusCode, ms: Date.now() - started })); });
    next();
  });

  // Another website can make a browser send our cookie, but it can neither add this header nor fake the origin.
  api.use((req, _res, next) => {
    if (["GET", "HEAD"].includes(req.method)) { next(); return; }
    const origin = req.get("origin");
    if (req.get("x-veya") !== "1" || (origin && origin.replace(/^https?:\/\//, "") !== req.get("host"))) { next(new HttpError(403, "foreign_request")); return; }
    next();
  });

  // Not "/health": ad blockers stop requests to that address.
  api.get("/status", route(async (_req, res) => {
    const database = await databaseState();
    res.status(database === "ok" || database === "off" ? 200 : 503).json({ service: "veya", database, signup: config.signup, mail: config.mailer.on, realPatients: config.realPatients });
  }));

  if (pool && images) {
    const sessions = createSessions(pool, config.secureCookies);
    const ready = async () => {
      const state = checked ? "ok" : await databaseState();
      if (state !== "ok") throw new HttpError(503, `database_${state}`);
    };
    api.use((_req, _res, next) => { ready().then(() => next(), next); });
    api.use((req, res, next) => (req.path === "/screenings/import" ? next() : express.json({ limit: "64kb" })(req, res, next)));
    const ai = createAiClient(config.aiUrl);
    api.get("/ai", route(async (req, res) => { await sessions.person(req); res.json({ ready: await ai.isReady() }); }));
    api.use(accountRoutes(config, pool, sessions), clinicRoutes(config, pool, sessions), patientRoutes(pool, sessions), screeningRoutes(pool, images, sessions, nudge));
  }

  api.use((_req, _res, next) => next(new HttpError(pool ? 404 : 503, pool ? "not_found" : "database_off")));
  api.use((error: Error & { status?: number; code?: string; constraint?: string }, req: Request, res: Response, _next: NextFunction) => {
    const answer = (status: number, code: string, fields?: string[]) => { res.status(status).json({ error: { code, fields, requestId: res.locals.requestId } }); };
    if (!res.headersSent && error instanceof HttpError) { answer(error.status, error.code, error.fields); return; }
    if (!res.headersSent && error.code === "23505") { answer(409, error.constraint === "users_email_unique" ? "email_taken" : "conflict"); return; }
    if (error.status === 413) { answer(413, "too_large"); return; }
    if (error.status && error.status < 500) { answer(error.status, "invalid_request"); return; } // broken JSON
    console.error(JSON.stringify({ event: "error", id: res.locals.requestId, method: req.method, path: req.path, code: error.code, message: error.message }));
    if (res.headersSent) res.end(); else answer(500, "server_error");
  });
  return app;
}
