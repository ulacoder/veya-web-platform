// Runs against a real PostgreSQL. Set TEST_DATABASE_URL to an EMPTY throwaway database: its "veya" schema is dropped.
import type { AddressInfo } from "node:net";
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../server/app";
import { createPool, migrate } from "../server/db";

const url = process.env.TEST_DATABASE_URL;

type Json = Record<string, any>;
class Browser {
  cookie = "";
  constructor(private base: string) {}
  async call(method: string, path: string, body?: unknown, headers: Record<string, string> = { "X-Veya": "1" }) {
    const response = await fetch(`${this.base}/api${path}`, { method, headers: { ...headers, ...(body ? { "Content-Type": "application/json" } : {}), cookie: this.cookie }, body: body ? JSON.stringify(body) : undefined });
    const set = response.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0];
    const raw = await response.text();
    return { status: response.status, set, body: (raw ? JSON.parse(raw) : {}) as Json };
  }
}

const status = (value: string) => ({ probability: 0.5, status: value });
const screening = (over: Json = {}) => ({
  name: "Тест Пациент", id: "VE-1", eye: "OD", risk: "High risk", scannedAt: new Date().toISOString(), date: "Dec 22, 2026", time: "10:00", score: "90%",
  initials: "ТП", thumb: "fundus-amber", notes: "note", image: "data:image/jpeg;base64,AAAA",
  result: { screening: { dr: status("positive"), glaucoma: status("uncertain"), cataract: status("negative") } }, ...over,
});

describe.skipIf(!url)("backend", () => {
  const pool = createPool(url || "postgres://unused");
  let server: Server; let ai: Server; let base = "";
  const browser = () => new Browser(base);
  const newClinic = async (address: string) => {
    const admin = browser();
    const made = await admin.call("POST", "/auth/clinic", { code: "secret-code", hospital: "Clinic", name: "Admin", email: address, password: "long-password-1" });
    expect(made.status).toBe(201);
    return admin;
  };
  const newDoctor = async (admin: Browser, address: string) => {
    const { body } = await admin.call("POST", "/admin/users", { name: "Doctor", email: address, role: "doctor" });
    const doctor = browser();
    expect((await doctor.call("POST", "/auth/login", { email: address, password: body.temporaryPassword })).body.user.mustChangePassword).toBe(true);
    expect((await doctor.call("GET", "/screenings")).body.error).toBe("password_change_required");
    expect((await doctor.call("POST", "/auth/password", { current: body.temporaryPassword, next: "doctor-password-1" })).status).toBe(200);
    return doctor;
  };
  const listen = async (s: Server) => { await new Promise<void>((done) => s.listen(0, "127.0.0.1", done)); return `http://127.0.0.1:${(s.address() as AddressInfo).port}`; };

  beforeAll(async () => {
    await pool.query("DROP SCHEMA IF EXISTS veya CASCADE");
    await Promise.all([migrate(pool), migrate(pool)]); // two servers starting at once
    ai = createServer((req, res) => { let size = 0; req.on("data", (d) => { size += d.length; }).on("end", () => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ size, url: req.url })); }); });
    const aiUrl = await listen(ai);
    server = createServer(createApp({ pool, signupCode: "secret-code", aiUrl }));
    base = await listen(server);
  });
  afterAll(async () => { server?.close(); ai?.close(); await pool.end(); });

  it("reports the database state", async () => {
    expect((await browser().call("GET", "/health")).body.database).toBe("ok");
  });

  it("creates a clinic only with the right code", async () => {
    const wrong = await browser().call("POST", "/auth/clinic", { code: "nope", hospital: "X", name: "X", email: "x@x.kz", password: "long-password-1" });
    expect(wrong.status).toBe(403);
  });

  it("protects the session cookie and never returns the password hash", async () => {
    await newClinic("cookie@a.kz");
    const login = await browser().call("POST", "/auth/login", { email: "COOKIE@a.kz", password: "long-password-1" });
    expect(login.set).toMatch(/HttpOnly/); expect(login.set).toMatch(/Secure/); expect(login.set).toMatch(/SameSite=Lax/);
    expect(JSON.stringify(login.body)).not.toMatch(/scrypt|hash/i);
    const stored = await pool.query("SELECT password_hash FROM veya.users WHERE email = 'cookie@a.kz'");
    expect(stored.rows[0].password_hash).not.toContain("long-password-1");
  });

  it("refuses requests without a login or without our header", async () => {
    expect((await browser().call("GET", "/screenings")).status).toBe(401);
    expect((await browser().call("GET", "/admin/overview")).status).toBe(401);
    expect((await browser().call("POST", "/predict", { a: 1 })).status).toBe(401);
    expect((await browser().call("POST", "/auth/login", { email: "cookie@a.kz", password: "long-password-1" }, {})).body.error).toBe("missing_header");
  });

  it("saves a screening once, returns it in full, and hides it from other doctors and clinics", async () => {
    const admin = await newClinic("admin@b.kz");
    const doctor = await newDoctor(admin, "doctor1@b.kz");
    const other = await newDoctor(admin, "doctor2@b.kz");
    const stranger = await newClinic("admin@c.kz");
    const path = "/screenings/local-00000001";
    expect((await doctor.call("PUT", path, screening())).status).toBe(201);
    expect((await doctor.call("PUT", path, screening())).status).toBe(200);
    const list = (await doctor.call("GET", "/screenings")).body.screenings;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ recordId: "local-00000001", name: "Тест Пациент", id: "VE-1", doctor: "Doctor" });
    expect(list[0].image).toBeUndefined();
    expect((await doctor.call("GET", path)).body.screening.image).toBe("data:image/jpeg;base64,AAAA");
    for (const b of [other, stranger]) {
      expect((await b.call("GET", "/screenings")).body.screenings).toHaveLength(0);
      expect((await b.call("GET", path)).status).toBe(404);
      expect((await b.call("DELETE", path)).status).toBe(404);
    }
    expect((await other.call("PUT", path, screening())).status).toBe(409);
    expect((await stranger.call("PUT", path, screening())).status).toBe(201); // the same id in another clinic is another record
    expect((await admin.call("GET", "/screenings")).body.screenings).toHaveLength(1);

    const overview = (await admin.call("GET", "/admin/overview")).body;
    expect(overview.totals).toMatchObject({ total: 1, patients: 1, referred: 1, dr: 1, glaucoma: 0, cataract: 0 });
    expect(overview.days).toHaveLength(14);
    expect(overview.days.at(-1).count).toBe(1);
    expect((await doctor.call("GET", "/admin/overview")).status).toBe(403);
    expect((await doctor.call("GET", "/admin/audit")).status).toBe(403);
    expect((await doctor.call("POST", "/admin/users", { name: "x", email: "y@y.kz", role: "admin" })).status).toBe(403);

    expect((await doctor.call("DELETE", path)).status).toBe(204);
    expect((await doctor.call("GET", "/screenings")).body.screenings).toHaveLength(0);
    expect((await doctor.call("PUT", path, screening())).status).toBe(200); // a late copy does not bring it back
    expect((await doctor.call("GET", "/screenings")).body.screenings).toHaveLength(0);
    const actions = (await admin.call("GET", "/admin/audit")).body.entries.map((e: Json) => e.action);
    for (const action of ["screening.save", "screening.open", "screening.delete", "user.create", "password.change"]) expect(actions).toContain(action);
  });

  it("rejects bad data", async () => {
    const admin = await newClinic("admin@d.kz");
    for (const bad of [{ eye: "XX" }, { image: "https://evil.example/x.png" }, { scannedAt: "yesterday" }, { name: "" }]) expect((await admin.call("PUT", "/screenings/local-00000009", screening(bad))).status).toBe(400);
    expect((await admin.call("PUT", "/screenings/local-00000009", screening({ notes: "'; DROP TABLE veya.users; --" }))).status).toBe(201);
    expect((await admin.call("GET", "/screenings")).status).toBe(200);
    expect((await admin.call("PUT", "/screenings/local-00000010", { big: "x".repeat(5_000_000) })).status).toBe(413);
  });

  it("disabling a doctor ends their session at once, and an administrator cannot lock themselves out", async () => {
    const admin = await newClinic("admin@e.kz");
    const doctor = await newDoctor(admin, "doctor@e.kz");
    const users = (await admin.call("GET", "/admin/overview")).body.users as Json[];
    const id = users.find((u) => u.role === "doctor")!.id;
    expect((await admin.call("PATCH", `/admin/users/${users.find((u) => u.role === "admin")!.id}`, { active: false })).body.error).toBe("not_yourself");
    const stranger = await newClinic("admin@f.kz");
    expect((await stranger.call("PATCH", `/admin/users/${id}`, { active: false })).status).toBe(404);
    expect((await stranger.call("POST", `/admin/users/${id}/reset`)).status).toBe(404);
    expect((await admin.call("PATCH", `/admin/users/${id}`, { active: false })).status).toBe(204);
    expect((await doctor.call("GET", "/screenings")).status).toBe(401);
    expect((await doctor.call("POST", "/auth/login", { email: "doctor@e.kz", password: "doctor-password-1" })).status).toBe(401);
  });

  it("stops password guessing", async () => {
    await newClinic("admin@g.kz");
    const b = browser();
    for (let i = 0; i < 8; i++) expect((await b.call("POST", "/auth/login", { email: "admin@g.kz", password: "guess" })).status).toBe(401);
    expect((await b.call("POST", "/auth/login", { email: "admin@g.kz", password: "long-password-1" })).status).toBe(429);
    // the doctor at another address is not locked out by a stranger's guesses
    await pool.query("UPDATE veya.login_failures SET ip = '203.0.113.9' WHERE email = 'admin@g.kz'");
    expect((await b.call("POST", "/auth/login", { email: "admin@g.kz", password: "long-password-1" })).status).toBe(200);
  });

  it("counts guesses that arrive at the same moment", async () => {
    await newClinic("admin@p.kz");
    const answers = await Promise.all(Array.from({ length: 30 }, () => browser().call("POST", "/auth/login", { email: "admin@p.kz", password: "guess" })));
    expect(answers.filter((a) => a.status === 401).length).toBeLessThanOrEqual(8);
    await pool.query("DELETE FROM veya.login_failures");
  });

  it("restores a deleted screening only when asked to, and only the owner's", async () => {
    const admin = await newClinic("admin@r.kz");
    const doctor = await newDoctor(admin, "doctor@r.kz");
    const path = "/screenings/local-restore1";
    await doctor.call("PUT", path, screening());
    await doctor.call("DELETE", path);
    expect((await admin.call("PUT", `${path}?restore=1`, screening())).status).toBe(409);
    await doctor.call("PUT", path, screening());
    expect((await doctor.call("GET", "/screenings")).body.screenings).toHaveLength(0);
    expect((await doctor.call("PUT", `${path}?restore=1`, screening())).status).toBe(200);
    expect((await doctor.call("GET", "/screenings")).body.screenings).toHaveLength(1);
  });

  it("returns a history longer than one page completely, without copies", async () => {
    const admin = await newClinic("admin@l.kz");
    await admin.call("PUT", "/screenings/local-first001", screening());
    await pool.query(`INSERT INTO veya.screenings (clinic_id, record_id, patient_id, user_id, eye, risk, dr, glaucoma, cataract, scanned_at, summary, details)
      SELECT clinic_id, 'local-copy' || n, patient_id, user_id, eye, risk, dr, glaucoma, cataract, scanned_at - (n / 3) * interval '1 second', summary, details
      FROM veya.screenings, generate_series(1, 1200) n WHERE record_id = 'local-first001'`);
    const ids: string[] = [];
    for (let next: string | null = ""; next !== null;) {
      const { body } = await admin.call("GET", `/screenings${next ? `?before=${encodeURIComponent(next)}` : ""}`);
      ids.push(...body.screenings.map((s: Json) => s.recordId));
      next = body.next;
    }
    expect(ids).toHaveLength(1201);
    expect(new Set(ids).size).toBe(1201);
    expect((await admin.call("GET", "/screenings?before=bad")).status).toBe(400);
  });

  it("nobody can rewrite the audit log", async () => {
    await expect(pool.query("UPDATE veya.audit_log SET action = 'x'")).rejects.toThrow(/append-only/);
    await expect(pool.query("DELETE FROM veya.audit_log")).rejects.toThrow(/append-only/);
  });

  it("passes a photo to the AI server unchanged", async () => {
    const admin = await newClinic("admin@h.kz");
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(300_000)]), "eye.jpg");
    const response = await fetch(`${base}/api/predict?lang=ru`, { method: "POST", body: form, headers: { "X-Veya": "1", cookie: admin.cookie } });
    const body = await response.json() as Json;
    expect(body.size).toBeGreaterThan(300_000);
    expect(body.url).toBe("/predict?lang=ru");
  });
});

it("without a database the API says so instead of failing", async () => {
  const server = createServer(createApp({ pool: null }));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const b = new Browser(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  expect((await b.call("GET", "/health")).body.database).toBe("off");
  expect((await b.call("POST", "/auth/login", { email: "a@a.kz", password: "x" })).status).toBe(503);
  server.close();
});
