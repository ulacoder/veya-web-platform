import { randomUUID } from "node:crypto";
import { Router } from "express";
import type pg from "pg";
import { z } from "zod";
import { inScope, type Db } from "./db.js";
import { HttpError, parse, route } from "./http.js";
import { audit, isAdmin, type Sessions } from "./session.js";

export type NewPatient = { id?: string; name: string; number?: string };
export type PatientRow = { id: string; name: string; number: string };

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The patient a screening belongs to. A number that already belongs to someone with another name is not reused: the new
 * person gets the next free number. A spare record is harmless, a photo in the wrong patient's record is not.
 */
export async function findOrCreatePatient(db: Db, clinicId: string, { id, name, number }: NewPatient): Promise<PatientRow> {
  await db.query("SELECT 1 FROM clinics WHERE id = $1 FOR UPDATE", [clinicId]); // two phones must not give out one number
  const find = async (column: "id" | "number", value: string) =>
    (await db.query(`SELECT id, name, number FROM patients WHERE ${column} = $1 AND deleted_at IS NULL`, [value])).rows[0] as PatientRow | undefined;
  const known = id && (await find("id", id));
  if (known) return known;
  const holder = number && (await find("number", number));
  if (holder && sameName(holder.name, name)) return holder;

  const isFree = async (value: string) => !(await db.query("SELECT 1 FROM patients WHERE number = $1", [value])).rowCount;
  let free = number && (await isFree(number)) ? number : "";
  while (!free) {
    const { rows } = await db.query("UPDATE clinics SET last_patient_number = last_patient_number + 1 WHERE id = $1 RETURNING last_patient_number AS n", [clinicId]);
    const next = `VE-${String(rows[0].n).padStart(5, "0")}`;
    if (await isFree(next)) free = next;
  }
  const patient = { id: id ?? randomUUID(), name, number: free };
  await db.query("INSERT INTO patients (clinic_id, id, number, name) VALUES ($1, $2, $3, $4)", [clinicId, patient.id, patient.number, patient.name]);
  return patient;
}

export function patientRoutes(pool: pg.Pool, sessions: Sessions) {
  const router = Router();

  router.get("/patients", route(async (req, res) => {
    const person = await sessions.person(req);
    const query = parse(z.string().trim().min(2).max(100), req.query.q);
    const { rows } = await inScope(pool, person, (db) => db.query(
      `SELECT p.id, p.name, p.number, (SELECT age FROM screenings s WHERE s.patient_id = p.id ORDER BY taken_at DESC LIMIT 1) AS age
       FROM patients p WHERE p.deleted_at IS NULL AND strpos(lower(p.name || ' ' || p.number), lower($1)) > 0 ORDER BY p.name LIMIT 10`, [query]));
    res.json({ patients: rows });
  }));

  // The patient withdrew the consent: the record and all screenings disappear now, the files a month later (see cleanUp).
  router.delete("/patients/:id", route(async (req, res) => {
    const person = await sessions.person(req);
    if (!isAdmin(person)) throw new HttpError(403, "admins_only");
    const id = parse(z.uuid(), req.params.id);
    await inScope(pool, person, async (db) => {
      const done = await db.query("UPDATE patients SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL", [id]);
      if (!done.rowCount) throw new HttpError(404, "not_found");
      await db.query("DELETE FROM analysis_jobs WHERE screening_id IN (SELECT id FROM screenings WHERE patient_id = $1)", [id]);
      await db.query("UPDATE screenings SET deleted_at = now() WHERE patient_id = $1 AND deleted_at IS NULL", [id]);
      await audit(db, req, person, "patient.delete", id);
    });
    res.status(204).end();
  }));

  return router;
}
