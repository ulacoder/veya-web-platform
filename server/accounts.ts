// Clinic registration, sign-in, invitations and passwords.
import { randomUUID } from "node:crypto";
import { Router, type Request, type Response } from "express";
import type pg from "pg";
import { z } from "zod";
import type { Config } from "./config.js";
import { inScope, type Db, type Scope } from "./db.js";
import { HttpError, parse, route, text } from "./http.js";
import { hashPassword, sameText, sha256, verifyPassword } from "./secrets.js";
import { audit, type Person, type Sessions } from "./session.js";

export const email = z.string().trim().toLowerCase().max(200).pipe(z.email());
const password = z.string().min(10, "password_too_short").max(200);
const token = z.string().min(20).max(100);

export function accountRoutes(config: Config, pool: pg.Pool, sessions: Sessions) {
  const router = Router();

  const describe = async (person: Person) => {
    const { rows: clinics } = await inScope(pool, person, (db) => db.query(
      "SELECT c.id, c.name, m.role FROM memberships m JOIN clinics c ON c.id = m.clinic_id WHERE m.user_id = $1 AND m.active ORDER BY m.created_at", [person.userId]));
    return { user: { id: person.userId, name: person.name, email: person.email }, clinic: { id: person.clinicId, name: person.clinic }, role: person.role, clinics, realPatients: config.realPatients };
  };
  const signIn = async (req: Request, res: Response, scope: Required<Scope>, address: string, db: Db) => {
    await sessions.forgetAttempts(db, address, req.ip);
    await db.query("UPDATE users SET last_login_at = now() WHERE id = $1", [scope.userId]);
    await sessions.start(db, res, scope);
  };
  const personOf = async (scope: Required<Scope>): Promise<Person> => inScope(pool, scope, async (db) => (await db.query(
    `SELECT u.id AS "userId", m.clinic_id AS "clinicId", m.role, u.name, u.email, c.name AS clinic FROM memberships m
     JOIN users u ON u.id = m.user_id JOIN clinics c ON c.id = m.clinic_id WHERE m.clinic_id = $1 AND m.user_id = $2`, [scope.clinicId, scope.userId])).rows[0]);

  router.post("/clinics", route(async (req, res) => {
    if (config.signup === "closed") throw new HttpError(403, "signup_closed");
    const body = parse(z.object({ clinic: text(200), name: text(200), email, password, code: z.string().max(200).default("") }), req.body);
    await sessions.countAttempt(body.email, req.ip);
    if (config.signup === "code" && !sameText(body.code, config.signupCode ?? "")) throw new HttpError(403, "wrong_code");
    const hash = await hashPassword(body.password);
    const scope = { clinicId: randomUUID(), userId: randomUUID() };
    await inScope(pool, scope, async (db) => {
      await db.query("INSERT INTO clinics (id, name) VALUES ($1, $2)", [scope.clinicId, body.clinic]);
      await db.query("INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, $3, $4)", [scope.userId, body.email, body.name, hash]);
      await db.query("INSERT INTO memberships (clinic_id, user_id, role) VALUES ($1, $2, 'owner')", [scope.clinicId, scope.userId]);
      await db.query("INSERT INTO subscriptions (clinic_id) VALUES ($1)", [scope.clinicId]);
      await audit(db, req, scope, "clinic.create");
      await signIn(req, res, scope, body.email, db);
    });
    res.status(201).json(await describe(await personOf(scope)));
  }));

  let decoy: Promise<string> | undefined;
  /** An unknown email takes as long as a wrong password, so nobody can find out who has an account. */
  const checkPassword = async (address: string, given: string): Promise<string | null> => {
    const account = await inScope(pool, {}, async (db) => (await db.query("SELECT * FROM find_login($1)", [address])).rows[0]);
    const matches = await verifyPassword(given, account?.password_hash ?? (await (decoy ??= hashPassword("decoy"))));
    return account && matches ? account.id : null;
  };
  const clinicsOf = async (userId: string): Promise<string[]> => inScope(pool, { userId }, async (db) =>
    (await db.query("SELECT clinic_id FROM memberships WHERE user_id = $1 AND active ORDER BY created_at", [userId])).rows.map((row) => row.clinic_id));

  router.post("/session", route(async (req, res) => {
    const body = parse(z.object({ email, password: z.string().min(1).max(200) }), req.body);
    await sessions.countAttempt(body.email, req.ip);
    const userId = await checkPassword(body.email, body.password);
    if (!userId) throw new HttpError(401, "wrong_credentials");
    const [clinicId] = await clinicsOf(userId);
    if (!clinicId) throw new HttpError(403, "no_clinic");
    const scope = { clinicId, userId };
    await inScope(pool, scope, async (db) => { await signIn(req, res, scope, body.email, db); await audit(db, req, scope, "login"); });
    res.json(await describe(await personOf(scope)));
  }));

  router.get("/session", route(async (req, res) => { res.json(await describe(await sessions.person(req))); }));

  router.delete("/session", route(async (req, res) => {
    const person = await sessions.person(req).catch(() => null);
    if (person) await inScope(pool, person, (db) => db.query("DELETE FROM sessions WHERE token_hash = $1", [sessions.currentHash(req)]));
    sessions.clearCookie(res).status(204).end();
  }));

  router.put("/session/clinic", route(async (req, res) => {
    const person = await sessions.person(req);
    const { clinicId } = parse(z.object({ clinicId: z.uuid() }), req.body);
    if (!(await clinicsOf(person.userId)).includes(clinicId)) throw new HttpError(404, "not_found");
    await inScope(pool, { clinicId, userId: person.userId }, (db) => db.query("UPDATE sessions SET clinic_id = $2 WHERE token_hash = $1", [sessions.currentHash(req), clinicId]));
    res.json(await describe(await personOf({ clinicId, userId: person.userId })));
  }));

  router.patch("/me", route(async (req, res) => {
    const person = await sessions.person(req);
    const { name } = parse(z.object({ name: text(200) }), req.body);
    await inScope(pool, person, (db) => db.query("UPDATE users SET name = $2 WHERE id = $1", [person.userId, name]));
    res.json(await describe({ ...person, name }));
  }));

  router.put("/me/password", route(async (req, res) => {
    const person = await sessions.person(req);
    const body = parse(z.object({ current: z.string().max(200), next: password }), req.body);
    await sessions.countAttempt(person.email, req.ip);
    if (!(await checkPassword(person.email, body.current))) throw new HttpError(403, "wrong_password");
    const hash = await hashPassword(body.next);
    await inScope(pool, person, async (db) => {
      await sessions.forgetAttempts(db, person.email, req.ip);
      await db.query("UPDATE users SET password_hash = $2 WHERE id = $1", [person.userId, hash]);
      await db.query("DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2", [person.userId, sessions.currentHash(req)]);
      await audit(db, req, person, "password.change");
    });
    res.status(204).end();
  }));

  const findInvite = async (value: string) => {
    const invite = await inScope(pool, {}, async (db) => (await db.query("SELECT * FROM find_invite($1)", [sha256(value)])).rows[0]);
    if (!invite) throw new HttpError(404, "link_expired");
    return invite as { id: string; clinic_id: string; clinic: string; email: string; role: Person["role"]; user_id: string | null };
  };

  router.post("/invites/lookup", route(async (req, res) => {
    const invite = await findInvite(parse(z.object({ token }), req.body).token);
    res.json({ clinic: invite.clinic, email: invite.email, role: invite.role, hasAccount: Boolean(invite.user_id) });
  }));

  // Someone who already works in another clinic proves it with their own password and keeps one account for both.
  router.post("/invites/accept", route(async (req, res) => {
    const body = parse(z.object({ token, name: text(200).optional(), password: z.string().max(200) }), req.body);
    const invite = await findInvite(body.token);
    const scope = { clinicId: invite.clinic_id, userId: invite.user_id ?? randomUUID() };
    let hash = "";
    if (invite.user_id) {
      await sessions.countAttempt(invite.email, req.ip);
      if (!(await checkPassword(invite.email, body.password))) throw new HttpError(403, "wrong_password");
    } else {
      parse(z.object({ name: text(200), password }), body);
      hash = await hashPassword(body.password);
    }
    await inScope(pool, scope, async (db) => {
      const taken = await db.query("UPDATE invites SET accepted_at = now() WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL", [invite.id]);
      if (!taken.rowCount) throw new HttpError(404, "link_expired");
      if (!invite.user_id) await db.query("INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, $3, $4)", [scope.userId, invite.email, body.name, hash]);
      await db.query(
        `INSERT INTO memberships (clinic_id, user_id, role) VALUES ($1, $2, $3)
         ON CONFLICT (clinic_id, user_id) DO UPDATE SET role = EXCLUDED.role, active = true WHERE memberships.role <> 'owner'`, [scope.clinicId, scope.userId, invite.role]);
      await audit(db, req, scope, "invite.accept", invite.role);
      await signIn(req, res, scope, invite.email, db);
    });
    res.status(201).json(await describe(await personOf(scope)));
  }));

  router.post("/password-resets/use", route(async (req, res) => {
    const body = parse(z.object({ token, password }), req.body);
    const hash = await hashPassword(body.password);
    const reset = await inScope(pool, {}, async (db) => (await db.query("SELECT * FROM find_reset($1)", [sha256(body.token)])).rows[0]);
    if (!reset) throw new HttpError(404, "link_expired");
    const scope = { clinicId: reset.clinic_id as string, userId: reset.user_id as string };
    await inScope(pool, scope, async (db) => {
      const used = await db.query("UPDATE password_resets SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL", [sha256(body.token)]);
      if (!used.rowCount) throw new HttpError(404, "link_expired");
      await db.query("UPDATE users SET password_hash = $2 WHERE id = $1", [scope.userId, hash]);
      await db.query("DELETE FROM sessions WHERE user_id = $1", [scope.userId]);
      await audit(db, req, scope, "password.reset");
    });
    res.json({ email: reset.email });
  }));

  return router;
}
