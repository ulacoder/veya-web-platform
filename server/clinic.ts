// The clinic itself: staff, invitations, devices, the activity log and the data of the pilot.
import { randomUUID } from "node:crypto";
import { Router } from "express";
import type pg from "pg";
import { z } from "zod";
import { email } from "./accounts.js";
import type { Config } from "./config.js";
import { inScope, type Db } from "./db.js";
import { HttpError, parse, route, text } from "./http.js";
import { language } from "./mail.js";
import { newToken, sha256 } from "./secrets.js";
import { audit, isAdmin, mayManage, type Person, type Role, type Sessions } from "./session.js";

const INVITE_DAYS = 7;
const RESET_HOURS = 24;

export function clinicRoutes(config: Config, pool: pg.Pool, sessions: Sessions) {
  const router = Router();
  const admin = async (req: Parameters<Sessions["person"]>[0]) => {
    const person = await sessions.person(req);
    if (!isAdmin(person)) throw new HttpError(403, "admins_only");
    return person;
  };

  router.get("/clinic", route(async (req, res) => {
    const person = await admin(req);
    res.json(await inScope(pool, person, async (db) => {
      const members = await db.query(
        `SELECT u.id, u.name, u.email, m.role, m.active, u.totp_on AS "codeOn", u.last_login_at AS "lastLoginAt",
           (SELECT count(*)::int FROM screenings s WHERE s.clinic_id = m.clinic_id AND s.created_by = m.user_id AND s.deleted_at IS NULL) AS screenings
         FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.clinic_id = $1 ORDER BY m.created_at`, [person.clinicId]);
      const invites = await db.query(`SELECT id, email, role, expires_at AS "expiresAt" FROM invites WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now() ORDER BY created_at`);
      const plan = await db.query(
        `SELECT s.plan_id AS plan, p.monthly_analyses AS "limit", coalesce((SELECT analyses FROM usage_monthly WHERE month = date_trunc('month', now() AT TIME ZONE 'Asia/Almaty')::date), 0) AS used
         FROM subscriptions s JOIN plans p ON p.id = s.plan_id`);
      const reviewed = await db.query(`SELECT count(DISTINCT screening_id)::int AS count, count(DISTINCT screening_id) FILTER (WHERE ai_hidden)::int AS blind FROM doctor_reviews`);
      const { rows } = await db.query("SELECT blind_review, keep_years FROM clinics WHERE id = $1", [person.clinicId]);
      return { name: person.clinic, members: members.rows, invites: invites.rows, usage: plan.rows[0], reviewed: reviewed.rows[0].count, blindReviewed: reviewed.rows[0].blind, blindReview: rows[0].blind_review, keepYears: rows[0].keep_years };
    }));
  }));

  router.patch("/clinic", route(async (req, res) => {
    const person = await admin(req);
    const { name, blindReview, keepYears } = parse(z.object({ name: text(200).optional(), blindReview: z.boolean().optional(), keepYears: z.number().int().min(1).max(50).nullable().optional() }), req.body);
    await inScope(pool, person, async (db) => {
      if (name !== undefined) { await db.query("UPDATE clinics SET name = $1 WHERE id = $2", [name, person.clinicId]); await audit(db, req, person, "clinic.rename"); }
      if (blindReview !== undefined) { await db.query("UPDATE clinics SET blind_review = $1 WHERE id = $2", [blindReview, person.clinicId]); await audit(db, req, person, blindReview ? "clinic.blind_on" : "clinic.blind_off"); }
      if (keepYears !== undefined) { await db.query("UPDATE clinics SET keep_years = $1 WHERE id = $2", [keepYears, person.clinicId]); await audit(db, req, person, "clinic.keep", String(keepYears ?? "∞")); }
    });
    res.status(204).end();
  }));

  router.post("/clinic/invites", route(async (req, res) => {
    const person = await admin(req);
    const body = parse(z.object({ email, role: z.enum(["admin", "doctor", "nurse"]), language }), req.body);
    if (!mayManage(person.role, body.role)) throw new HttpError(403, "role_not_allowed");
    const token = newToken();
    await inScope(pool, person, async (db) => {
      const member = await db.query("SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.clinic_id = $1 AND u.email = $2 AND m.active", [person.clinicId, body.email]);
      if (member.rowCount) throw new HttpError(409, "already_member");
      await db.query("UPDATE invites SET revoked_at = now() WHERE email = $1 AND accepted_at IS NULL AND revoked_at IS NULL", [body.email]); // only the newest link works
      await db.query("INSERT INTO invites (clinic_id, id, email, role, token_hash, created_by, expires_at) VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(days => $7))",
        [person.clinicId, randomUUID(), body.email, body.role, sha256(token), person.userId, INVITE_DAYS]);
      await audit(db, req, person, "invite.create", body.role);
    });
    res.status(201).json({ token, emailed: await config.mailer.invite(body.email, token, person.clinic, body.language) });
  }));

  router.delete("/clinic/invites/:id", route(async (req, res) => {
    const person = await admin(req);
    const id = parse(z.uuid(), req.params.id);
    await inScope(pool, person, async (db) => {
      const done = await db.query("UPDATE invites SET revoked_at = now() WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL", [id]);
      if (!done.rowCount) throw new HttpError(404, "not_found");
      await audit(db, req, person, "invite.revoke", id);
    });
    res.status(204).end();
  }));

  /** A colleague this administrator may change. Nobody changes themselves, so a clinic always keeps its owner. */
  const colleague = async (db: Db, person: Person, value: string) => {
    const id = parse(z.uuid(), value);
    const row = (await db.query("SELECT m.role, u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.clinic_id = $1 AND m.user_id = $2", [person.clinicId, id])).rows[0] as { role: Role; email: string } | undefined;
    if (!row) throw new HttpError(404, "not_found");
    if (id === person.userId || !mayManage(person.role, row.role)) throw new HttpError(403, "role_not_allowed");
    return { id, ...row };
  };

  router.patch("/clinic/members/:id", route(async (req, res) => {
    const person = await admin(req);
    const body = parse(z.object({ role: z.enum(["admin", "doctor", "nurse"]).optional(), active: z.boolean().optional() }), req.body);
    await inScope(pool, person, async (db) => {
      const { id } = await colleague(db, person, req.params.id);
      if (body.role) {
        if (!mayManage(person.role, body.role)) throw new HttpError(403, "role_not_allowed");
        await db.query("UPDATE memberships SET role = $3 WHERE clinic_id = $1 AND user_id = $2", [person.clinicId, id, body.role]);
        await audit(db, req, person, "member.role", `${id} ${body.role}`);
      }
      if (body.active !== undefined) {
        await db.query("UPDATE memberships SET active = $3 WHERE clinic_id = $1 AND user_id = $2", [person.clinicId, id, body.active]);
        if (!body.active) await db.query("DELETE FROM sessions WHERE clinic_id = $1 AND user_id = $2", [person.clinicId, id]);
        await audit(db, req, person, body.active ? "member.enable" : "member.disable", id);
      }
    });
    res.status(204).end();
  }));

  router.post("/clinic/members/:id/password-reset", route(async (req, res) => {
    const person = await admin(req);
    const body = parse(z.object({ language }), req.body ?? {});
    const token = newToken();
    const address = await inScope(pool, person, async (db) => {
      const member = await colleague(db, person, req.params.id);
      if ((await db.query("SELECT works_elsewhere($1, $2) AS yes", [member.id, person.clinicId])).rows[0].yes) throw new HttpError(409, "works_elsewhere");
      await db.query("UPDATE password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL", [member.id]);
      await db.query("INSERT INTO password_resets (token_hash, user_id, clinic_id, created_by, expires_at) VALUES ($1, $2, $3, $4, now() + make_interval(hours => $5))", [sha256(token), member.id, person.clinicId, person.userId, RESET_HOURS]);
      await audit(db, req, person, "member.reset", member.id);
      return member.email;
    });
    res.status(201).json({ token, emailed: await config.mailer.passwordReset(address, token, RESET_HOURS, body.language) });
  }));

  router.delete("/clinic/members/:id/code", route(async (req, res) => {
    const person = await admin(req);
    await inScope(pool, person, async (db) => {
      const { id } = await colleague(db, person, req.params.id);
      if (!(await db.query("SELECT switch_code_off($1) AS done", [id])).rows[0].done) throw new HttpError(409, "works_elsewhere");
      await audit(db, req, person, "member.code_off", id);
    });
    res.status(204).end();
  }));

  router.get("/clinic/audit", route(async (req, res) => {
    const person = await admin(req);
    const { rows } = await inScope(pool, person, (db) => db.query(
      `SELECT a.id, a.action, a.target, a.ip, a.at, u.name AS "user" FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 100`));
    res.json({ entries: rows });
  }));

  // The AI's numbers next to the doctors' findings, one line for every doctor who judged the screening: the finding made
  // before the AI's answer was shown, otherwise the newest one. No names, no notes.
  router.get("/clinic/reviews.csv", route(async (req, res) => {
    const person = await admin(req);
    const { rows } = await inScope(pool, person, async (db) => {
      await audit(db, req, person, "reviews.export");
      return db.query(
        `SELECT s.id AS screening, p.id AS patient, s.eye, s.age, s.taken_at, d.phone, d.lens, d.adapter_version, s.status, a.model, a.model_version,
           s.dr AS ai_dr, s.glaucoma AS ai_glaucoma, s.cataract AS ai_cataract,
           s.result #>> '{screening,dr,probability}' AS ai_dr_probability, s.result #>> '{dr_grade,class}' AS ai_dr_grade,
           s.result #>> '{screening,glaucoma,probability}' AS ai_glaucoma_probability, s.result #>> '{screening,cataract,probability}' AS ai_cataract_probability,
           left(r.reviewer_id::text, 8) AS reviewer, r.reviewer_role, r.ai_hidden, r.basis, r.photo_ok, r.dr AS doctor_dr, r.dr_grade AS doctor_dr_grade, r.glaucoma AS doctor_glaucoma, r.cataract AS doctor_cataract, r.created_at AS reviewed_at
         FROM screenings s JOIN patients p ON p.id = s.patient_id
         JOIN (SELECT DISTINCT ON (screening_id, reviewer_id) * FROM doctor_reviews ORDER BY screening_id, reviewer_id, ai_hidden DESC, created_at DESC) r ON r.screening_id = s.id
         LEFT JOIN ai_results a ON a.screening_id = s.id AND a.position = s.main_photo LEFT JOIN devices d ON d.id = s.device_id
         WHERE s.deleted_at IS NULL ORDER BY s.taken_at, r.created_at`);
    });
    const cell = (value: unknown) => {
      const plain = value instanceof Date ? value.toISOString() : String(value ?? "");
      return `"${plain.replace(/^[=+\-@]/, "'$&").replaceAll('"', '""')}"`; // a leading "=" would run as a formula in Excel
    };
    const header = Object.keys(rows[0] ?? { screening: "" });
    res.attachment("veya-reviews.csv").type("text/csv").send(`\uFEFF${[header, ...rows.map((row) => header.map((key) => cell(row[key])))].map((line) => line.join(",")).join("\r\n")}`);
  }));

  router.get("/devices", route(async (req, res) => {
    const person = await sessions.person(req);
    const { rows } = await inScope(pool, person, (db) => db.query(`SELECT id, phone, lens, adapter_version AS "adapterVersion" FROM devices WHERE retired_at IS NULL ORDER BY created_at`));
    res.json({ devices: rows });
  }));

  router.post("/devices", route(async (req, res) => {
    const person = await admin(req);
    const body = parse(z.object({ phone: text(100), lens: text(100), adapterVersion: text(50) }), req.body);
    const id = randomUUID();
    await inScope(pool, person, async (db) => {
      await db.query("INSERT INTO devices (clinic_id, id, phone, lens, adapter_version) VALUES ($1, $2, $3, $4, $5)", [person.clinicId, id, body.phone, body.lens, body.adapterVersion]);
      await audit(db, req, person, "device.add", id);
    });
    res.status(201).json({ id, ...body });
  }));

  router.delete("/devices/:id", route(async (req, res) => {
    const person = await admin(req);
    const id = parse(z.uuid(), req.params.id);
    await inScope(pool, person, async (db) => {
      const done = await db.query("UPDATE devices SET retired_at = now() WHERE id = $1 AND retired_at IS NULL", [id]);
      if (!done.rowCount) throw new HttpError(404, "not_found");
      await audit(db, req, person, "device.retire", id);
    });
    res.status(204).end();
  }));

  return router;
}
