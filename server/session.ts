import type { Request, Response } from "express";
import type pg from "pg";
import { inScope, type Db, type Scope } from "./db.js";
import { HttpError } from "./http.js";
import { newToken, sha256 } from "./secrets.js";

export type Role = "owner" | "admin" | "doctor" | "nurse";
export type Person = Required<Scope> & { role: Role; name: string; email: string; clinic: string };

export const isAdmin = ({ role }: Pick<Person, "role">) => role === "owner" || role === "admin";
export const isMedic = ({ role }: Pick<Person, "role">) => role !== "nurse";
/** The owner manages everyone else, an administrator manages doctors and nurses. */
export const mayManage = (actor: Role, target: Role) => target !== "owner" && (actor === "owner" || (actor === "admin" && target !== "admin"));

const SESSION_DAYS = 7;
const ATTEMPTS = { minutes: 15, perEmailAndIp: 8, perEmail: 60, perIp: 60 };

export type Sessions = ReturnType<typeof createSessions>;

export function createSessions(pool: pg.Pool, secure: boolean) {
  const name = secure ? "__Host-veya" : "veya"; // "__Host-": the browser refuses this cookie from a neighbouring subdomain
  const cookie = { httpOnly: true, secure, sameSite: "lax" as const, path: "/" };
  const tokenOf = (req: Request) => (req.headers.cookie ?? "").split(/;\s*/).find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1);

  return {
    async person(req: Request): Promise<Person> {
      const token = tokenOf(req);
      if (!token) throw new HttpError(401, "not_signed_in");
      const row = await inScope(pool, {}, async (db) => (await db.query("SELECT * FROM find_session($1)", [sha256(token)])).rows[0]);
      if (!row) throw new HttpError(401, "not_signed_in");
      return { userId: row.user_id, clinicId: row.clinic_id, role: row.role, name: row.name, email: row.email, clinic: row.clinic };
    },
    /** Call inside the scope of the person who signs in. */
    async start(db: Db, res: Response, { clinicId, userId }: Required<Scope>) {
      const token = newToken();
      await db.query("INSERT INTO sessions (token_hash, user_id, clinic_id, expires_at) VALUES ($1, $2, $3, now() + make_interval(days => $4))", [sha256(token), userId, clinicId, SESSION_DAYS]);
      res.cookie(name, token, { ...cookie, maxAge: SESSION_DAYS * 86_400_000 });
    },
    currentHash: (req: Request) => sha256(tokenOf(req) ?? ""),
    clearCookie: (res: Response) => res.clearCookie(name, cookie),

    /** The attempt is written down before the password is checked, so a hundred parallel guesses are all counted. The
     *  strict limit is per email AND address: a stranger's wrong guesses must not lock the doctor out. */
    async countAttempt(email: string, ip = "") {
      const hash = sha256(email);
      const seen = await inScope(pool, {}, async (db) => {
        await db.query("INSERT INTO login_attempts (email_hash, ip) VALUES ($1, $2)", [hash, ip]);
        return (await db.query(
          `SELECT count(*) FILTER (WHERE email_hash = $1 AND ip = $2)::int AS both, count(*) FILTER (WHERE email_hash = $1)::int AS email, count(*) FILTER (WHERE ip = $2)::int AS ip
           FROM login_attempts WHERE at > now() - make_interval(mins => $3)`, [hash, ip, ATTEMPTS.minutes])).rows[0];
      });
      if (seen.both > ATTEMPTS.perEmailAndIp || seen.email > ATTEMPTS.perEmail || seen.ip > ATTEMPTS.perIp) throw new HttpError(429, "too_many_attempts");
    },
    forgetAttempts: (db: Db, email: string, ip = "") => db.query("DELETE FROM login_attempts WHERE email_hash = $1 AND ip = $2", [sha256(email), ip]),
  };
}

/** "target" is an id or a role, never a name: the log must not collect patients' data. */
export const audit = (db: Db, req: Request, { clinicId, userId }: Required<Scope>, action: string, target?: string) =>
  db.query("INSERT INTO audit_log (clinic_id, user_id, action, target, ip) VALUES ($1, $2, $3, $4, $5)", [clinicId, userId, action, target ?? null, req.ip ?? null]);
