// A real server on a real PostgreSQL, with a stand-in for the AI. Every test file gets a database of its own.
import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import { createAiClient } from "../../server/ai";
import { createApp } from "../../server/app";
import type { Config } from "../../server/config";
import { createPool } from "../../server/db";
import { diskStore } from "../../server/images";
import { noMail } from "../../server/mail";
import { createVault, sealedStore } from "../../server/vault";
import { migrate, readMigrations } from "../../server/migrate";
import { processNext } from "../../server/queue";
import { response } from "../fixtures";

/** A superuser of a throwaway PostgreSQL 16, for example postgres://postgres@127.0.0.1:5432/postgres */
export const ADMIN_URL = process.env.TEST_DATABASE_URL;
export const PASSWORD = "long-password-1";
export const DATA_KEY = "ab".repeat(32);
/** 8×8 pixels of the colour of a retina. */
export const JPEG = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABQODxIPDRQSEBIXFRQYHjIhHhwcHj0sLiQySUBMS0dARkVQWnNiUFVtVkVGZIhlbXd7gYKBTmCNl4x9lnN+gXz/2wBDARUXFx4aHjshITt8U0ZTfHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHz/wAARCAAIAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwCGiiivPPVP/9k=", "base64");
const HEATMAP = `data:image/jpeg;base64,${JPEG.toString("base64")}`;

type Json = Record<string, any>;

export class Browser {
  cookie = "";
  constructor(private base: string, private ip = "10.0.0.1") {}
  async call(method: string, address: string, body?: unknown, headers: Record<string, string> = { "X-Veya": "1" }) {
    const raw = Buffer.isBuffer(body);
    const answer = await fetch(`${this.base}/api${address}`, {
      method,
      headers: { ...headers, cookie: this.cookie, "x-forwarded-for": this.ip, ...(body && !raw ? { "Content-Type": "application/json" } : {}) },
      body: raw ? new Uint8Array(body) : body ? JSON.stringify(body) : undefined,
    });
    const set = answer.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0];
    const bytes = Buffer.from(await answer.arrayBuffer());
    const isJson = answer.headers.get("content-type")?.includes("json");
    return { status: answer.status, set, bytes, body: (isJson ? JSON.parse(bytes.toString()) : {}) as Json, error: isJson ? JSON.parse(bytes.toString()).error?.code : undefined };
  }
}

export async function freshDatabase() {
  const name = `veya_test_${randomBytes(6).toString("hex")}`;
  const admin = createPool(ADMIN_URL!, 1);
  await admin.query(`CREATE DATABASE ${name}`);
  const url = (user?: string) => { const next = new URL(ADMIN_URL!); next.pathname = `/${name}`; if (user) { next.username = user; next.password = "app-password"; } return next.toString(); };
  const owner = createPool(url(), 3);
  const pools = [owner];
  return {
    owner, name,
    /** The role veya_app is common to the whole PostgreSQL, so test files that run side by side take turns. */
    async build() {
      const turn = await admin.connect();
      try { await turn.query("SELECT pg_advisory_lock(838594)"); return await migrate(owner, await readMigrations(), "app-password"); }
      finally { await turn.query("SELECT pg_advisory_unlock(838594)"); turn.release(); }
    },
    asApp: () => { const pool = createPool(url("veya_app"), 5); pools.push(pool); return pool; },
    async drop() { await Promise.all(pools.map((pool) => pool.end())); await admin.query(`DROP DATABASE ${name} WITH (FORCE)`); await admin.end(); },
  };
}

const listen = async (server: Server) => { await new Promise<void>((done) => server.listen(0, "127.0.0.1", done)); return `http://127.0.0.1:${(server.address() as AddressInfo).port}`; };

/** "site": also serves the built page, for tests in a real browser. */
export async function startVeya(settings: Partial<Config> = {}, site?: string) {
  const database = await freshDatabase();
  await database.build();
  const folder = await mkdtemp(path.join(tmpdir(), "veya-images-"));
  const pool = database.asApp();

  /** What the AI does with the next photos: an answer, an HTTP status, or 200 by default. */
  const ai = { answers: [] as (Json | number)[], seen: 0 };
  const aiServer = createServer((req, res) => {
    req.resume().on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/model") { res.end(JSON.stringify({ model_name: "test", thresholds: { dr: 0.4 }, doubt_zones: { dr: [0.3, 0.4] } })); return; }
      ai.seen++;
      const next = ai.answers.shift() ?? response();
      if (typeof next === "number") { res.statusCode = next; res.end("{}"); return; }
      res.end(JSON.stringify({ ...next, explanation: { ...next.explanation, heatmap: HEATMAP, heatmap_disease: "dr", heatmaps: { dr: HEATMAP } } }));
    });
  });
  const aiUrl = await listen(aiServer);
  const vault = createVault(DATA_KEY);
  const config: Config = { pool, images: sealedStore(diskStore(folder), vault), imagesDir: folder, vault, alerts: { site: "http://localhost" }, watchBackups: false, mailer: noMail, signup: "code", signupCode: "secret-code", aiUrl, aiParallel: 1, realPatients: true, secureCookies: true, trustProxy: true, ...settings };
  const app = createApp(config);
  if (site) app.use(express.static(site)).get("*", (_req, res) => { res.sendFile(path.join(site, "index.html")); });
  const web = createServer(app);
  const base = await listen(web);
  const tools = { pool, images: config.images!, ai: createAiClient(aiUrl), parallel: 1 };

  let people = 0;
  const browser = () => new Browser(base, `10.1.${++people >> 8}.${people & 255}`);
  const clinic = async (email: string) => {
    const owner = browser();
    const made = await owner.call("POST", "/clinics", { code: "secret-code", clinic: `Clinic of ${email}`, name: "Owner", email, password: PASSWORD });
    if (made.status !== 201) throw new Error(`clinic: ${made.status} ${made.error}`);
    return owner;
  };
  const colleague = async (admin: Browser, email: string, role: string) => {
    const invite = await admin.call("POST", "/clinic/invites", { email, role });
    const person = browser();
    const joined = await person.call("POST", "/invites/accept", { token: invite.body.token, name: `The ${role}`, password: PASSWORD });
    if (joined.status !== 201) throw new Error(`invite: ${invite.error ?? joined.error}`);
    return person;
  };
  const screening = (over: Json = {}) => ({ patient: { id: randomUUID(), name: "Test Patient" }, eye: "OD", language: "ru", takenAt: new Date().toISOString(), photos: 1, consent: true, ...over });
  /** Everything the page does: the record, the photos with previews, the start of the analysis. */
  const upload = async (person: Browser, over: Json = {}, id: string = randomUUID()) => {
    const body = screening(over);
    const made = await person.call("PUT", `/screenings/${id}`, body);
    if (made.status !== 201) throw new Error(`screening: ${made.status} ${made.error}`);
    for (let i = 0; i < body.photos; i++) for (const kind of ["photo", "preview"]) await person.call("PUT", `/screenings/${id}/${kind}/${i}`, JPEG);
    const started = await person.call("POST", `/screenings/${id}/analyse`);
    if (started.status !== 202) throw new Error(`analyse: ${started.status} ${started.error}`);
    return { id, patient: made.body.patient as { id: string; name: string; number: string } };
  };
  return {
    address: base.replace("127.0.0.1", "localhost"), database, pool, folder, ai, tools, browser, clinic, colleague, screening, upload,
    work: async () => { let done = 0; while (await processNext(tools)) done++; return done; },
    async stop() { web.close(); aiServer.close(); await database.drop(); await rm(folder, { recursive: true, force: true }); },
  };
}
export type Veya = Awaited<ReturnType<typeof startVeya>>;
