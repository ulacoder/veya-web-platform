import { timingSafeEqual } from "node:crypto";
import { Readable } from "node:stream";
import express, { type NextFunction, type Request, type Response } from "express";
import type pg from "pg";
import { z } from "zod";
import { diseaseStatus, type InferenceResult } from "../client/src/lib/clinical.js";
import { migrate, transaction, type Queryable } from "./db.js";
import { hashPassword, hashToken, newToken, temporaryPassword, verifyPassword } from "./passwords.js";

type User = { id: string; clinicId: string; email: string; name: string; hospital: string; role: "admin" | "doctor"; mustChangePassword: boolean };
type Options = { pool: pg.Pool | null; signupCode?: string; aiUrl?: string; secureCookies?: boolean; trustProxy?: boolean };

const COOKIE = "veya_session";
const SESSION_DAYS = 7;
const LIMITS = { minutes: 15, perEmailAndIp: 8, perEmail: 60, perIp: 60 };
const PAGE = 500;

// The same list is in vercel.json for the files Vercel serves itself; tests/security-headers.test.ts keeps them equal.
export const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self' data: blob: https: http://127.0.0.1:8000; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  "Referrer-Policy": "same-origin",
  "Strict-Transport-Security": "max-age=31536000",
  "X-Content-Type-Options": "nosniff",
};

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

const text = (max: number) => z.string().trim().min(1).max(max);
const email = z.string().trim().toLowerCase().max(200).pipe(z.email());
const password = z.string().min(10).max(200);
const picture = z.string().regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/);
const screeningBody = z.object({
  name: text(200), id: text(100), eye: z.enum(["OD", "OS"]), risk: z.enum(["High risk", "Normal"]),
  scannedAt: z.iso.datetime(), date: z.string().max(40), time: z.string().max(40), score: z.string().max(10),
  initials: z.string().max(10), thumb: z.string().regex(/^[a-z-]{1,40}$/), age: z.string().max(3).optional(), notes: z.string().max(5000).optional(), consentAt: z.iso.datetime().optional(),
  latencyMs: z.number().nonnegative().optional(), video: z.record(z.string(), z.unknown()).optional(),
  result: z.record(z.string(), z.unknown()).nullish(), image: picture.optional(),
  explanation: z.record(z.string(), z.unknown()).optional(), recommendations: z.record(z.string(), z.unknown()).optional(),
});

const parse = <T extends z.ZodType>(schema: T, value: unknown): z.infer<T> => {
  const result = schema.safeParse(value);
  if (!result.success) throw new HttpError(400, "invalid_input");
  return result.data;
};
const sameText = (a: string, b: string) => { const x = Buffer.from(hashToken(a)); const y = Buffer.from(hashToken(b)); return timingSafeEqual(x, y); };
const readCookie = (req: Request) => (req.headers.cookie || "").split(/;\s*/).find((part) => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
const publicUser = ({ clinicId: _clinicId, ...user }: User) => user;

export function createApp({ pool, signupCode, aiUrl, secureCookies = true, trustProxy = false }: Options) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", trustProxy ? 1 : false);
  app.use((_req, res, next) => { res.set(SECURITY_HEADERS); next(); });
  const api = express.Router();
  app.use("/api", api);

  let ready: Promise<void> | null = null;
  const database = async (): Promise<pg.Pool> => {
    if (!pool) throw new HttpError(503, "no_database");
    ready ??= migrate(pool).catch((error) => { ready = null; throw error; }); // retry on the next request
    await ready;
    return pool;
  };
  const audit = (db: Queryable, req: Request, user: Pick<User, "id" | "clinicId">, action: string, target?: string) =>
    db.query("INSERT INTO veya.audit_log (clinic_id, user_id, action, target, ip) VALUES ($1, $2, $3, $4, $5)", [user.clinicId, user.id, action, target ?? null, req.ip ?? null]);

  const cookieOptions = { httpOnly: true, secure: secureCookies, sameSite: "lax" as const, path: "/" };
  const startSession = async (db: Queryable, userId: string) => {
    const token = newToken();
    await db.query("DELETE FROM veya.sessions WHERE expires_at < now()");
    await db.query("INSERT INTO veya.sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(days => $3))", [hashToken(token), userId, SESSION_DAYS]);
    return token;
  };
  const sendSession = (res: Response, token: string) => res.cookie(COOKIE, token, { ...cookieOptions, maxAge: SESSION_DAYS * 86_400_000 });

  const currentUser = async (req: Request, allowTemporaryPassword = false): Promise<User> => {
    const db = await database();
    const token = readCookie(req);
    if (!token) throw new HttpError(401, "not_signed_in");
    const { rows } = await db.query(
      `SELECT u.id, u.clinic_id AS "clinicId", u.email, u.name, c.name AS hospital, u.role, u.must_change_password AS "mustChangePassword"
       FROM veya.sessions s JOIN veya.users u ON u.id = s.user_id JOIN veya.clinics c ON c.id = u.clinic_id
       WHERE s.token_hash = $1 AND s.expires_at > now() AND u.active`, [hashToken(token)]);
    const user = rows[0] as User | undefined;
    if (!user) throw new HttpError(401, "not_signed_in");
    if (user.mustChangePassword && !allowTemporaryPassword) throw new HttpError(403, "password_change_required");
    return user;
  };
  const currentAdmin = async (req: Request) => {
    const user = await currentUser(req);
    if (user.role !== "admin") throw new HttpError(403, "admins_only");
    return user;
  };
  const route = (handler: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => { handler(req, res).catch(next); };

  api.use((req, res, next) => {
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    // Another website can make a browser send our cookie, but it cannot add this header. It blocks forged requests.
    if (!["GET", "HEAD"].includes(req.method) && req.get("X-Veya") !== "1") { next(new HttpError(403, "missing_header")); return; }
    next();
  });

  // Self-hosted servers only: the AI container has no public address, so signed-in doctors reach it through here.
  if (aiUrl) {
    api.post("/predict", route(async (req, res) => {
      await currentUser(req);
      if (Number(req.headers["content-length"] || 0) > 26 * 1024 * 1024) throw new HttpError(413, "too_large");
      const target = new URL("/predict", aiUrl);
      target.search = new URL(req.originalUrl, "http://localhost").search;
      const answer = await fetch(target, {
        method: "POST", headers: { "content-type": req.get("content-type") || "" }, body: Readable.toWeb(req) as unknown as BodyInit,
        duplex: "half", signal: AbortSignal.timeout(120_000),
      } as RequestInit).catch(() => { throw new HttpError(502, "ai_unavailable"); });
      res.status(answer.status).type(answer.headers.get("content-type") || "application/json").send(Buffer.from(await answer.arrayBuffer()));
    }));
  }

  api.use(express.json({ limit: "4mb" }));

  api.get("/health", route(async (_req, res) => {
    if (!pool) { res.json({ service: "veya", database: "off" }); return; }
    try { await (await database()).query("SELECT 1"); res.json({ service: "veya", database: "ok" }); }
    catch (error) { console.error("health:", (error as Error).message); res.status(503).json({ service: "veya", database: "down" }); }
  }));

  // ---------------------------------------------------------------- accounts
  api.post("/auth/clinic", route(async (req, res) => {
    const db = await database();
    if (!signupCode) throw new HttpError(403, "signup_closed");
    const body = parse(z.object({ code: z.string().max(200), hospital: text(200), name: text(200), email, password }), req.body);
    await countAttempt(db, body.email, req.ip);
    if (!sameText(body.code, signupCode)) throw new HttpError(403, "wrong_code");
    const hash = await hashPassword(body.password);
    const token = await transaction(db, async (tx) => {
      const clinic = (await tx.query("INSERT INTO veya.clinics (name) VALUES ($1) RETURNING id", [body.hospital])).rows[0];
      const user = (await tx.query("INSERT INTO veya.users (clinic_id, email, name, role, password_hash, last_login_at) VALUES ($1, $2, $3, 'admin', $4, now()) RETURNING id", [clinic.id, body.email, body.name, hash])).rows[0];
      await forgetAttempts(tx, body.email, req.ip);
      await audit(tx, req, { id: user.id, clinicId: clinic.id }, "clinic.create", body.hospital);
      return startSession(tx, user.id);
    });
    sendSession(res, token);
    req.headers.cookie = `${COOKIE}=${token}`;
    res.status(201).json({ user: publicUser(await currentUser(req)) });
  }));

  // The attempt is written down before the password is checked, so a hundred parallel guesses are all counted.
  // The strict limit is per email AND address: a stranger's wrong guesses must not lock the doctor out.
  const countAttempt = async (db: Queryable, address: string, ip = "") => {
    await db.query("DELETE FROM veya.login_failures WHERE at < now() - interval '1 day'");
    await db.query("INSERT INTO veya.login_failures (email, ip) VALUES ($1, $2)", [address, ip]);
    const { rows } = await db.query(
      `SELECT count(*) FILTER (WHERE email = $1 AND ip = $2)::int AS both, count(*) FILTER (WHERE email = $1)::int AS "byEmail", count(*) FILTER (WHERE ip = $2)::int AS "byIp"
       FROM veya.login_failures WHERE at > now() - make_interval(mins => $3)`, [address, ip, LIMITS.minutes]);
    if (rows[0].both > LIMITS.perEmailAndIp || rows[0].byEmail > LIMITS.perEmail || rows[0].byIp > LIMITS.perIp) throw new HttpError(429, "too_many_attempts");
  };
  const forgetAttempts = (db: Queryable, address: string, ip = "") => db.query("DELETE FROM veya.login_failures WHERE email = $1 AND ip = $2", [address, ip]);
  let decoy: Promise<string> | null = null;

  api.post("/auth/login", route(async (req, res) => {
    const db = await database();
    const body = parse(z.object({ email, password: z.string().min(1).max(200) }), req.body);
    await countAttempt(db, body.email, req.ip);
    const row = (await db.query("SELECT id, clinic_id, password_hash, active FROM veya.users WHERE email = $1", [body.email])).rows[0];
    // An unknown email takes as long as a wrong password, so nobody can find out who has an account.
    const matches = await verifyPassword(body.password, row?.password_hash ?? (await (decoy ??= hashPassword("decoy"))));
    if (!row || !matches || !row.active) {
      if (row) await audit(db, req, { id: row.id, clinicId: row.clinic_id }, "login.failed");
      throw new HttpError(401, "wrong_credentials");
    }
    const token = await transaction(db, async (tx) => {
      await forgetAttempts(tx, body.email, req.ip);
      await tx.query("UPDATE veya.users SET last_login_at = now() WHERE id = $1", [row.id]);
      await audit(tx, req, { id: row.id, clinicId: row.clinic_id }, "login");
      return startSession(tx, row.id);
    });
    sendSession(res, token);
    req.headers.cookie = `${COOKIE}=${token}`;
    res.json({ user: publicUser(await currentUser(req, true)) });
  }));

  api.post("/auth/logout", route(async (req, res) => {
    const token = readCookie(req);
    if (token) await (await database()).query("DELETE FROM veya.sessions WHERE token_hash = $1", [hashToken(token)]);
    res.clearCookie(COOKIE, cookieOptions).status(204).end();
  }));

  api.get("/auth/me", route(async (req, res) => { res.json({ user: publicUser(await currentUser(req, true)) }); }));

  api.patch("/auth/me", route(async (req, res) => {
    const user = await currentUser(req);
    const body = parse(z.object({ name: text(200) }), req.body);
    await pool!.query("UPDATE veya.users SET name = $2 WHERE id = $1", [user.id, body.name]);
    res.json({ user: publicUser({ ...user, name: body.name }) });
  }));

  api.post("/auth/password", route(async (req, res) => {
    const user = await currentUser(req, true);
    const body = parse(z.object({ current: z.string().max(200), next: password }), req.body);
    await countAttempt(pool!, user.email, req.ip);
    const row = (await pool!.query("SELECT password_hash FROM veya.users WHERE id = $1", [user.id])).rows[0];
    if (!(await verifyPassword(body.current, row.password_hash))) throw new HttpError(403, "wrong_password");
    if (body.current === body.next) throw new HttpError(400, "same_password");
    const hash = await hashPassword(body.next);
    await transaction(pool!, async (tx) => {
      await forgetAttempts(tx, user.email, req.ip);
      await tx.query("UPDATE veya.users SET password_hash = $2, must_change_password = false WHERE id = $1", [user.id, hash]);
      await tx.query("DELETE FROM veya.sessions WHERE user_id = $1 AND token_hash <> $2", [user.id, hashToken(readCookie(req)!)]);
      await audit(tx, req, user, "password.change");
    });
    res.json({ user: publicUser({ ...user, mustChangePassword: false }) });
  }));

  // ---------------------------------------------------------------- screenings
  // A doctor works with their own screenings, an administrator sees the whole clinic. No one sees another clinic.
  const visible = `s.clinic_id = $1 AND s.deleted_at IS NULL AND ($2::uuid IS NULL OR s.user_id = $2)`;
  const scope = (user: User) => [user.clinicId, user.role === "admin" ? null : user.id];

  api.get("/screenings", route(async (req, res) => {
    const user = await currentUser(req);
    const [at, id] = req.query.before ? parse(z.string().max(200).regex(/^[^|]+\|[\w-]+$/), req.query.before).split("|") : [null, null];
    const { rows } = await pool!.query(
      `SELECT s.record_id AS "recordId", s.summary, p.name, p.code AS id, u.name AS doctor, s.scanned_at AS at FROM veya.screenings s
       JOIN veya.patients p ON p.id = s.patient_id JOIN veya.users u ON u.id = s.user_id
       WHERE ${visible} AND ($3::timestamptz IS NULL OR (s.scanned_at, s.record_id) < ($3, $4))
       ORDER BY s.scanned_at DESC, s.record_id DESC LIMIT ${PAGE}`, [...scope(user), at && parse(z.iso.datetime(), at), id]);
    const last = rows.length === PAGE ? rows[PAGE - 1] : null;
    res.json({ screenings: rows.map(({ summary, at: _at, ...row }) => ({ ...summary, ...row })), next: last && `${last.at.toISOString()}|${last.recordId}` });
  }));

  api.get("/screenings/:recordId", route(async (req, res) => {
    const user = await currentUser(req);
    const row = (await pool!.query(
      `SELECT s.record_id AS "recordId", s.summary, s.details, p.name, p.code AS id, u.name AS doctor FROM veya.screenings s
       JOIN veya.patients p ON p.id = s.patient_id JOIN veya.users u ON u.id = s.user_id
       WHERE ${visible} AND s.record_id = $3`, [...scope(user), req.params.recordId])).rows[0];
    if (!row) throw new HttpError(404, "not_found");
    await audit(pool!, req, user, "screening.open", req.params.recordId);
    const { summary, details, ...rest } = row;
    res.json({ screening: { ...summary, ...details, ...rest } });
  }));

  // The browser makes the record id, so sending the same screening twice after a lost connection never creates a copy.
  api.put("/screenings/:recordId", route(async (req, res) => {
    const user = await currentUser(req);
    const recordId = parse(z.string().regex(/^[\w-]{8,80}$/), req.params.recordId);
    const { name, id: code, image, explanation, recommendations, ...summary } = parse(screeningBody, req.body);
    const result = summary.result as InferenceResult | null | undefined;
    const created = await transaction(pool!, async (tx) => {
      const patient = (await tx.query(
        `INSERT INTO veya.patients (clinic_id, code, name) VALUES ($1, $2, $3)
         ON CONFLICT (clinic_id, code, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [user.clinicId, code, name])).rows[0];
      const inserted = await tx.query(
        `INSERT INTO veya.screenings (clinic_id, record_id, patient_id, user_id, eye, risk, dr, glaucoma, cataract, scanned_at, summary, details)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT (clinic_id, record_id) DO NOTHING`,
        [user.clinicId, recordId, patient.id, user.id, summary.eye, summary.risk, diseaseStatus(result, "dr"), diseaseStatus(result, "glaucoma"), diseaseStatus(result, "cataract"),
          summary.scannedAt, JSON.stringify(summary), JSON.stringify({ image, explanation, recommendations })]);
      if (inserted.rowCount) { await audit(tx, req, user, "screening.save", recordId); return true; }
      const owner = (await tx.query("SELECT user_id FROM veya.screenings WHERE clinic_id = $1 AND record_id = $2", [user.clinicId, recordId])).rows[0];
      if (owner?.user_id !== user.id) throw new HttpError(409, "record_exists");
      if (req.query.restore === "1") { // the doctor restores a backup: bring back what was deleted
        const back = await tx.query("UPDATE veya.screenings SET deleted_at = NULL WHERE clinic_id = $1 AND record_id = $2 AND deleted_at IS NOT NULL", [user.clinicId, recordId]);
        if (back.rowCount) await audit(tx, req, user, "screening.restore", recordId);
      }
      return false;
    });
    res.status(created ? 201 : 200).json({ saved: true });
  }));

  api.delete("/screenings/:recordId", route(async (req, res) => {
    const user = await currentUser(req);
    await transaction(pool!, async (tx) => {
      const done = await tx.query(`UPDATE veya.screenings s SET deleted_at = now() WHERE ${visible} AND s.record_id = $3`, [...scope(user), req.params.recordId]);
      if (!done.rowCount) throw new HttpError(404, "not_found");
      await audit(tx, req, user, "screening.delete", req.params.recordId);
    });
    res.status(204).end();
  }));

  // ---------------------------------------------------------------- administration
  api.get("/admin/overview", route(async (req, res) => {
    const user = await currentAdmin(req);
    const [totals, doctors, days] = await Promise.all([
      pool!.query(
        `SELECT count(*)::int AS total, count(DISTINCT patient_id)::int AS patients, count(*) FILTER (WHERE risk = 'High risk')::int AS referred,
           count(*) FILTER (WHERE dr = 'positive')::int AS dr, count(*) FILTER (WHERE glaucoma = 'positive')::int AS glaucoma,
           count(*) FILTER (WHERE cataract = 'positive')::int AS cataract
         FROM veya.screenings WHERE clinic_id = $1 AND deleted_at IS NULL`, [user.clinicId]),
      pool!.query(
        `SELECT u.id, u.name, u.email, u.role, u.active, u.last_login_at AS "lastLoginAt", count(s.record_id)::int AS screenings
         FROM veya.users u LEFT JOIN veya.screenings s ON s.user_id = u.id AND s.deleted_at IS NULL
         WHERE u.clinic_id = $1 GROUP BY u.id ORDER BY u.created_at`, [user.clinicId]),
      pool!.query(
        `SELECT to_char(d, 'YYYY-MM-DD') AS day, count(s.record_id)::int AS count
         FROM generate_series((now() AT TIME ZONE 'Asia/Almaty')::date - 13, (now() AT TIME ZONE 'Asia/Almaty')::date, interval '1 day') d
         LEFT JOIN veya.screenings s ON s.clinic_id = $1 AND s.deleted_at IS NULL AND (s.scanned_at AT TIME ZONE 'Asia/Almaty')::date = d::date
         GROUP BY d ORDER BY d`, [user.clinicId]),
    ]);
    res.json({ totals: totals.rows[0], users: doctors.rows, days: days.rows });
  }));

  api.get("/admin/audit", route(async (req, res) => {
    const user = await currentAdmin(req);
    const { rows } = await pool!.query(
      `SELECT a.id, a.action, a.target, a.ip, a.at, u.name AS "user" FROM veya.audit_log a LEFT JOIN veya.users u ON u.id = a.user_id
       WHERE a.clinic_id = $1 ORDER BY a.id DESC LIMIT 100`, [user.clinicId]);
    res.json({ entries: rows });
  }));

  api.post("/admin/users", route(async (req, res) => {
    const admin = await currentAdmin(req);
    const body = parse(z.object({ name: text(200), email, role: z.enum(["admin", "doctor"]) }), req.body);
    const temporary = temporaryPassword();
    const hash = await hashPassword(temporary);
    await transaction(pool!, async (tx) => {
      await tx.query("INSERT INTO veya.users (clinic_id, email, name, role, password_hash, must_change_password) VALUES ($1, $2, $3, $4, $5, true)", [admin.clinicId, body.email, body.name, body.role, hash]);
      await audit(tx, req, admin, "user.create", body.email);
    });
    res.status(201).json({ temporaryPassword: temporary });
  }));

  const colleague = async (db: Queryable, admin: User, id: string) => {
    if (id === admin.id) throw new HttpError(400, "not_yourself"); // the clinic always keeps a working administrator
    const row = (await db.query("SELECT email FROM veya.users WHERE id = $1 AND clinic_id = $2 FOR UPDATE", [parse(z.uuid(), id), admin.clinicId])).rows[0];
    if (!row) throw new HttpError(404, "not_found");
    return row as { email: string };
  };

  api.patch("/admin/users/:id", route(async (req, res) => {
    const admin = await currentAdmin(req);
    const { active } = parse(z.object({ active: z.boolean() }), req.body);
    await transaction(pool!, async (tx) => {
      const { email: address } = await colleague(tx, admin, req.params.id);
      await tx.query("UPDATE veya.users SET active = $2 WHERE id = $1", [req.params.id, active]);
      if (!active) await tx.query("DELETE FROM veya.sessions WHERE user_id = $1", [req.params.id]);
      await audit(tx, req, admin, active ? "user.enable" : "user.disable", address);
    });
    res.status(204).end();
  }));

  api.post("/admin/users/:id/reset", route(async (req, res) => {
    const admin = await currentAdmin(req);
    const temporary = temporaryPassword();
    const hash = await hashPassword(temporary);
    await transaction(pool!, async (tx) => {
      const { email: address } = await colleague(tx, admin, req.params.id);
      await tx.query("UPDATE veya.users SET password_hash = $2, must_change_password = true WHERE id = $1", [req.params.id, hash]);
      await tx.query("DELETE FROM veya.sessions WHERE user_id = $1", [req.params.id]);
      await audit(tx, req, admin, "user.reset", address);
    });
    res.json({ temporaryPassword: temporary });
  }));

  api.use((_req, _res, next) => next(new HttpError(404, "not_found")));
  api.use((error: Error & { status?: number; code?: string }, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) { res.end(); return; }
    if (error instanceof HttpError) { res.status(error.status).json({ error: error.code }); return; }
    if (error.code === "23505") { res.status(409).json({ error: "already_exists" }); return; }
    if (error.status && error.status < 500) { res.status(error.status).json({ error: "invalid_request" }); return; } // broken or oversized JSON
    console.error("api error:", error.code ?? "", error.message); // no patient data in the log
    res.status(500).json({ error: "server_error" });
  });
  return app;
}
