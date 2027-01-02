// Screenings: upload in small steps that can be repeated after a lost connection, the queue, history, reviews.
import { randomUUID } from "node:crypto";
import express, { Router } from "express";
import type pg from "pg";
import { z } from "zod";
import { readAnswer } from "../client/src/lib/clinical.js";
import { combine } from "./ai.js";
import { inScope, type Db } from "./db.js";
import { HttpError, looksLikeIin, optionalText, parse, route, text } from "./http.js";
import { imageType, screeningFolder, type ImageStore } from "./images.js";
import { findOrCreatePatient } from "./patients.js";
import { enqueue } from "./queue.js";
import { finishScreening, fromDataUrl, saveAnswer, saveImage } from "./results.js";
import { sha256 } from "./secrets.js";
import { audit, isAdmin, isMedic, type Person, type Sessions } from "./session.js";

const PAGE = 50;
const MAX_PHOTO = "8mb";
const CONSENT_TEXT = "2026-12-31"; // change it together with the wording of "consent" in client/src/locales

const common = {
  eye: z.enum(["OD", "OS"]),
  age: z.number().int().min(0).max(130).optional(),
  notes: optionalText(5000).default(""),
  language: z.enum(["ru", "kk", "en"]),
  takenAt: z.iso.datetime(),
};
const newScreening = z.object({
  ...common,
  patient: z.object({ id: z.uuid(), name: text(200), number: optionalText(50).optional() }),
  photos: z.number().int().min(1).max(5),
  consent: z.literal(true),
  deviceId: z.uuid().optional(),
});
const oldScreening = z.object({
  ...common,
  recordId: z.string().min(1).max(100),
  notes: z.string().trim().max(5000).default(""),
  patient: z.object({ name: z.string().trim().min(1).max(200), number: z.string().trim().max(50) }),
  result: z.record(z.string(), z.unknown()),
  explanation: z.record(z.string(), z.unknown()).optional(),
  recommendations: z.record(z.string(), z.unknown()).optional(),
  retake: z.boolean().default(false),
  latencyMs: z.number().int().nonnegative().max(3_600_000).optional(),
  preview: z.string().optional(),
});
const review = z.object({
  basis: z.enum(["photo", "exam"]),
  photoOk: z.boolean(),
  dr: z.enum(["yes", "no", "unsure"]),
  drGrade: z.number().int().min(1).max(4).nullish(),
  glaucoma: z.enum(["yes", "no", "unsure"]),
  cataract: z.enum(["yes", "no", "unsure"]),
  comment: optionalText(2000).default(""),
}).refine((value) => !value.drGrade || value.dr === "yes", "grade_without_dr");

/** A nurse sees the screenings she made, doctors and administrators see the whole clinic. $1 is the nurse's id or empty. */
const VISIBLE = "s.deleted_at IS NULL AND ($1::uuid IS NULL OR s.created_by = $1)";
const onlyOwn = (person: Person) => (person.role === "nurse" ? person.userId : null);

/** Comparison mode: a doctor sees the AI's answer after her own finding, a nurse after any doctor's. $1 as in VISIBLE. */
const HIDDEN = `(s.blind AND s.status = 'done' AND NOT EXISTS (
  SELECT 1 FROM doctor_reviews h WHERE h.screening_id = s.id AND ($1::uuid IS NOT NULL OR h.reviewer_id = current_person())))`;

const FIELDS = `s.id, s.status, s.problem, s.eye, s.age, s.notes, s.taken_at AS "takenAt", s.analysis_ms AS "analysisMs", ${HIDDEN} AS hidden,
  CASE WHEN NOT ${HIDDEN} THEN s.needs_doctor END AS "needsDoctor", CASE WHEN NOT ${HIDDEN} THEN s.result END AS result,
  json_build_object('id', p.id, 'name', p.name, 'number', p.number) AS patient, u.name AS author, s.created_by = $2 AS mine,
  (SELECT i.id FROM screening_images i WHERE i.screening_id = s.id AND i.kind = 'preview' AND i.position = s.main_photo) AS "imageId",
  EXISTS (SELECT 1 FROM doctor_reviews r WHERE r.screening_id = s.id) AS reviewed`;
const FROM = "FROM screenings s JOIN patients p ON p.id = s.patient_id JOIN users u ON u.id = s.created_by";

/** Vercel has no lasting process: there each request also moves the queue. On an own server it does nothing. */
export type Nudge = () => void;

export function screeningRoutes(pool: pg.Pool, images: ImageStore, sessions: Sessions, nudge: Nudge) {
  const router = Router();
  const idOf = (req: express.Request) => parse(z.uuid(), req.params.id).toLowerCase();

  const find = async (db: Db, person: Person, id: string) => {
    const row = (await db.query(`SELECT s.status, s.created_by AS author, s.photo_count AS "photoCount", ${HIDDEN} AS hidden FROM screenings s WHERE ${VISIBLE} AND s.id = $2`, [onlyOwn(person), id])).rows[0];
    if (!row) throw new HttpError(404, "not_found");
    return row as { status: string; author: string; photoCount: number; hidden: boolean };
  };

  // -------------------------------------------------------------- upload: record, photos, start
  router.put("/screenings/:id", route(async (req, res) => {
    const person = await sessions.person(req);
    const id = idOf(req);
    const body = parse(newScreening, req.body);
    const patient = await inScope(pool, person, async (db) => {
      const before = (await db.query("SELECT p.id, p.name, p.number, s.created_by AS author, s.deleted_at FROM screenings s JOIN patients p ON p.id = s.patient_id WHERE s.id = $1", [id])).rows[0];
      if (before?.deleted_at) throw new HttpError(410, "deleted"); // a late copy does not bring it back
      if (before && before.author !== person.userId) throw new HttpError(409, "already_exists");
      if (before) return { id: before.id, name: before.name, number: before.number };
      if (body.deviceId && !(await db.query("SELECT 1 FROM devices WHERE id = $1", [body.deviceId])).rowCount) throw new HttpError(400, "invalid_input", ["deviceId"]);
      const owner = await findOrCreatePatient(db, person.clinicId, body.patient);
      await db.query(
        `INSERT INTO screenings (clinic_id, id, patient_id, created_by, device_id, source, eye, age, notes, language, photo_count, taken_at, blind)
         SELECT $1, $2, $3, $4, $5, 'app', $6, $7, $8, $9, $10, $11, blind_review FROM clinics WHERE id = $1`,
        [person.clinicId, id, owner.id, person.userId, body.deviceId ?? null, body.eye, body.age ?? null, body.notes, body.language, body.photos, body.takenAt]);
      await db.query("INSERT INTO consents (clinic_id, screening_id, patient_id, recorded_by, text_version, given_at) VALUES ($1, $2, $3, $4, $5, $6)",
        [person.clinicId, id, owner.id, person.userId, CONSENT_TEXT, body.takenAt]);
      await audit(db, req, person, "screening.create", id);
      return owner;
    });
    res.status(201).json({ patient });
  }));

  router.put("/screenings/:id/:kind/:position", express.raw({ type: () => true, limit: MAX_PHOTO }), route(async (req, res) => {
    const person = await sessions.person(req);
    const id = idOf(req);
    const kind = parse(z.enum(["photo", "preview"]), req.params.kind);
    const position = parse(z.coerce.number().int().min(0).max(4), req.params.position);
    const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const type = imageType(data);
    if (!type) throw new HttpError(415, "not_an_image");
    await inScope(pool, person, async (db) => {
      const { author, photoCount, status } = await find(db, person, id);
      if (author !== person.userId || position >= photoCount) throw new HttpError(404, "not_found");
      const saved = await db.query("SELECT 1 FROM screening_images WHERE screening_id = $1 AND kind = $2 AND position = $3", [id, kind, position]);
      if (saved.rowCount || status !== "uploading") return;
      await saveImage(db, images, { clinicId: person.clinicId, screeningId: id }, { id: randomUUID(), kind, position, type, data });
    });
    res.status(204).end();
  }));

  router.post("/screenings/:id/analyse", route(async (req, res) => {
    const person = await sessions.person(req);
    const id = idOf(req);
    await inScope(pool, person, async (db) => {
      const { status, photoCount } = await find(db, person, id);
      if (status !== "uploading" && status !== "failed") return;
      const { rows } = await db.query("SELECT count(*)::int AS saved FROM screening_images WHERE screening_id = $1 AND kind = 'photo'", [id]);
      if (rows[0].saved < photoCount) throw new HttpError(409, "photos_missing");
      await db.query("UPDATE screenings SET status = 'queued', problem = NULL, finished_at = NULL WHERE id = $1", [id]);
      await enqueue(db, person.clinicId, id);
    });
    nudge();
    res.status(202).json({ status: "queued" });
  }));

  // -------------------------------------------------------------- history
  router.get("/screenings", route(async (req, res) => {
    const person = await sessions.person(req);
    const query = parse(z.object({ q: z.string().trim().max(100).default(""), risk: z.enum(["all", "high", "normal"]).default("all"), before: z.string().max(100).optional() }), req.query);
    const [at, id] = query.before ? parse(z.tuple([z.iso.datetime(), z.uuid()]), query.before.split("|")) : [null, null];
    res.json(await inScope(pool, person, async (db) => {
      const own = onlyOwn(person);
      const { rows } = await db.query(
        `SELECT ${FIELDS} ${FROM} WHERE ${VISIBLE} AND s.status <> 'uploading'
         AND ($3 = '' OR strpos(lower(p.name || ' ' || p.number), lower($3)) > 0)
         AND ($4 = 'all' OR (NOT ${HIDDEN} AND s.needs_doctor = ($4 = 'high')))
         AND ($5::timestamptz IS NULL OR (s.taken_at, s.id) < ($5, $6::uuid))
         ORDER BY s.taken_at DESC, s.id DESC LIMIT ${PAGE + 1}`, [own, person.userId, query.q, query.risk, at, id]);
      const counts = (await db.query(
        `SELECT count(*)::int AS all, count(*) FILTER (WHERE s.needs_doctor AND NOT ${HIDDEN})::int AS high, count(*) FILTER (WHERE NOT s.needs_doctor AND NOT ${HIDDEN})::int AS normal
         FROM screenings s WHERE ${VISIBLE} AND s.status <> 'uploading'`, [own])).rows[0];
      const items = rows.slice(0, PAGE);
      const last = rows.length > PAGE ? items[PAGE - 1] : null;
      return { items, counts, next: last && `${last.takenAt.toISOString()}|${last.id}` };
    }));
  }));

  router.get("/stats", route(async (req, res) => {
    const person = await sessions.person(req);
    const day = (shift: number) => `(s.taken_at AT TIME ZONE 'Asia/Almaty')::date = (now() AT TIME ZONE 'Asia/Almaty')::date - ${shift}`;
    const { rows } = await inScope(pool, person, (db) => db.query(
      `SELECT count(*) FILTER (WHERE ${day(0)})::int AS "todayCount", count(*) FILTER (WHERE ${day(1)})::int AS "yesterdayCount", count(*) FILTER (WHERE s.needs_doctor AND NOT ${HIDDEN})::int AS "highRisk",
         count(*) FILTER (WHERE s.status = 'done')::int AS total, count(*) FILTER (WHERE s.dr = 'positive' AND NOT ${HIDDEN})::int AS dr,
         count(*) FILTER (WHERE s.glaucoma = 'positive' AND NOT ${HIDDEN})::int AS glaucoma, count(*) FILTER (WHERE s.cataract = 'positive' AND NOT ${HIDDEN})::int AS cataract,
         (SELECT avg(ms)::int FROM (SELECT s.analysis_ms AS ms FROM screenings s WHERE ${VISIBLE} AND s.analysis_ms > 0 ORDER BY s.taken_at DESC LIMIT 30) recent) AS "averageMs"
       FROM screenings s WHERE ${VISIBLE} AND s.status <> 'uploading'`, [onlyOwn(person)]));
    res.json(rows[0]);
  }));

  router.get("/screenings/:id", route(async (req, res) => {
    const person = await sessions.person(req);
    const id = idOf(req);
    const screening = await inScope(pool, person, async (db) => {
      const row = (await db.query(`SELECT ${FIELDS}, s.photo_count AS photos,
          (SELECT i.id FROM screening_images i WHERE i.screening_id = s.id AND i.kind = 'photo' AND i.position = s.main_photo) AS "photoId" ${FROM} WHERE ${VISIBLE} AND s.id = $3`, [onlyOwn(person), person.userId, id])).rows[0];
      if (!row) throw new HttpError(404, "not_found");
      const { rows: answers } = await db.query("SELECT position, raw FROM ai_results WHERE screening_id = $1 ORDER BY position", [id]);
      if (row.status === "queued") {
        const { rows } = await db.query("SELECT count(*)::int AS ahead FROM analysis_jobs WHERE state IN ('waiting', 'running') AND created_at < (SELECT created_at FROM analysis_jobs WHERE screening_id = $1)", [id]);
        return { ...row, analysed: answers.length, ahead: rows[0].ahead };
      }
      const seen = row.status === "done" ? combine(answers) : null;
      // Only the advice to take a better photo is told at once: the patient is still there.
      if (row.hidden) return { ...row, analysed: answers.length, retake: Boolean(seen && !("unreadable" in seen) && seen.answer.retake), reviews: [] };
      const details = !seen || "unreadable" in seen ? {} : { explanation: seen.answer.explanation, recommendations: seen.answer.recommendations, retake: seen.answer.retake, video: seen.video };
      const { rows: reviews } = await db.query(
        `SELECT r.id, r.basis, r.photo_ok AS "photoOk", r.dr, r.dr_grade AS "drGrade", r.glaucoma, r.cataract, r.comment, r.created_at AS at, u.name AS reviewer
         FROM doctor_reviews r JOIN users u ON u.id = r.reviewer_id WHERE r.screening_id = $1 ORDER BY r.created_at DESC`, [id]);
      return { ...row, analysed: answers.length, ...details, reviews };
    });
    if (screening.status === "queued") nudge();
    res.json(screening);
  }));

  /** The page asks for a screening again and again while it waits; this one call says that a person opened it. */
  router.post("/screenings/:id/opened", route(async (req, res) => {
    const person = await sessions.person(req);
    const id = idOf(req);
    await inScope(pool, person, async (db) => { await find(db, person, id); await audit(db, req, person, "screening.open", id); });
    res.status(204).end();
  }));

  router.delete("/screenings/:id", route(async (req, res) => {
    const person = await sessions.person(req);
    const id = idOf(req);
    await inScope(pool, person, async (db) => {
      const { author } = await find(db, person, id);
      if (author !== person.userId && !isAdmin(person)) throw new HttpError(403, "not_yours");
      await db.query("DELETE FROM analysis_jobs WHERE screening_id = $1", [id]);
      await db.query("UPDATE screenings SET deleted_at = now() WHERE id = $1", [id]);
      await audit(db, req, person, "screening.delete", id);
    });
    res.status(204).end();
  }));

  // -------------------------------------------------------------- the doctor's own finding
  router.post("/screenings/:id/reviews", route(async (req, res) => {
    const person = await sessions.person(req);
    if (!isMedic(person)) throw new HttpError(403, "doctors_only");
    const id = idOf(req);
    const body = parse(review, req.body);
    await inScope(pool, person, async (db) => {
      const { status, hidden } = await find(db, person, id);
      if (status !== "done" && status !== "unreadable") throw new HttpError(409, "not_finished");
      await db.query(
        `INSERT INTO doctor_reviews (clinic_id, id, screening_id, reviewer_id, reviewer_role, basis, photo_ok, dr, dr_grade, glaucoma, cataract, comment, ai_hidden)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [person.clinicId, randomUUID(), id, person.userId, person.role, body.basis, body.photoOk, body.dr, body.drGrade ?? null, body.glaucoma, body.cataract, body.comment, hidden]);
      await audit(db, req, person, "review.add", id);
    });
    res.status(201).json({ saved: true });
  }));

  // -------------------------------------------------------------- pictures
  router.get("/images/:id", route(async (req, res) => {
    const person = await sessions.person(req);
    const id = idOf(req);
    const image = await inScope(pool, person, async (db) => (await db.query(
      `SELECT i.screening_id AS screening, i.content_type AS type FROM screening_images i JOIN screenings s ON s.id = i.screening_id WHERE ${VISIBLE} AND i.id = $2 AND NOT (i.kind = 'heatmap' AND ${HIDDEN})`, [onlyOwn(person), id])).rows[0]);
    if (!image) throw new HttpError(404, "not_found");
    res.type(image.type).send(await images.get(`${screeningFolder(person.clinicId, image.screening)}/${id}`));
  }));

  // -------------------------------------------------------------- old history from a browser
  router.post("/screenings/import", express.json({ limit: "4mb" }), route(async (req, res) => {
    const person = await sessions.person(req);
    const body = parse(oldScreening, req.body);
    const raw = { result: body.result, screening: body.result.screening, explanation: body.explanation, recommendations: body.recommendations, quality_hint: { retake_suggested: body.retake } };
    const answer = readAnswer(raw);
    if (!answer || "unreadable" in answer) throw new HttpError(400, "invalid_input", ["result"]);
    // The same record gives the same id, so pressing the button twice does not copy anything.
    const hash = sha256(`${person.clinicId} ${body.recordId}`);
    const id = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
    const place = { clinicId: person.clinicId, screeningId: id };
    const added = await inScope(pool, person, async (db) => {
      if ((await db.query("SELECT 1 FROM screenings WHERE id = $1", [id])).rowCount) return false;
      const hide = (value: string) => value.replace(/(?<!\d)\d{12}(?!\d)/g, "").trim(); // old forms asked for the IIN
      const number = looksLikeIin(body.patient.number) ? undefined : body.patient.number || undefined;
      const patient = await findOrCreatePatient(db, person.clinicId, { name: hide(body.patient.name) || "—", number });
      await db.query(
        `INSERT INTO screenings (clinic_id, id, patient_id, created_by, source, eye, age, notes, language, photo_count, taken_at) VALUES ($1, $2, $3, $4, 'import', $5, $6, $7, $8, 1, $9)`,
        [person.clinicId, id, patient.id, person.userId, body.eye, body.age ?? null, hide(body.notes), body.language, body.takenAt]);
      const preview = fromDataUrl(body.preview);
      if (preview) await saveImage(db, images, place, { id: randomUUID(), kind: "preview", position: 0, ...preview });
      await saveAnswer(db, images, place, 0, { raw, model: "browser-history", version: "unknown", thresholds: {}, durationMs: body.latencyMs ?? 0 });
      await finishScreening(db, place);
      await audit(db, req, person, "screening.import", id);
      return true;
    });
    res.status(added ? 201 : 200).json({ added });
  }));

  return router;
}
