// The queue of analyses. The photo is already saved when a job appears here, so the doctor may close the page.
import type pg from "pg";
import { AiRefused, AiUnavailable, type AiClient } from "./ai.js";
import { inScope, type Db } from "./db.js";
import { screeningFolder, type ImageStore } from "./images.js";
import { finishScreening, saveAnswer } from "./results.js";

export type QueueTools = { pool: pg.Pool; images: ImageStore; ai: AiClient; parallel: number };

const LEASE_SECONDS = 300; // longer than the longest answer of the AI for one photo, see createAiClient
const RETRY_SECONDS = [10, 30, 60, 120, 300, 600, 1200]; // a sleeping AI server needs about a minute, a restart a few
const REFUSED_ATTEMPTS = 2;

export const enqueue = (db: Db, clinicId: string, screeningId: string) => db.query(
  `INSERT INTO analysis_jobs (clinic_id, screening_id) VALUES ($1, $2)
   ON CONFLICT (clinic_id, screening_id) DO UPDATE SET state = 'waiting', attempts = 0, run_after = now(), created_at = now(), last_error = NULL WHERE analysis_jobs.state = 'failed'`, [clinicId, screeningId]);

/** Takes one job from the queue and finishes it. Returns false when there is nothing to do now. */
export async function processNext({ pool, images, ai, parallel }: QueueTools): Promise<boolean> {
  const job = await inScope(pool, {}, async (db) => (await db.query("SELECT * FROM claim_job($1, $2)", [parallel, LEASE_SECONDS])).rows[0]);
  if (!job) return false;
  const scope = { clinicId: job.clinic_id as string };
  const place = { ...scope, screeningId: job.screening_id as string };
  // Another worker takes over a job whose lease ran out. "attempts" then differs and the late worker changes nothing.
  const mine = "screening_id = $1 AND attempts = $2 AND state = 'running'";
  const key = [place.screeningId, job.attempts];

  try {
    const { language, photos } = await inScope(pool, scope, async (db) => ({
      language: (await db.query("SELECT language FROM screenings WHERE id = $1", [place.screeningId])).rows[0].language as string,
      photos: (await db.query(
        `SELECT i.id, i.position, i.content_type AS type FROM screening_images i WHERE i.screening_id = $1 AND i.kind = 'photo'
         AND NOT EXISTS (SELECT 1 FROM ai_results a WHERE a.screening_id = i.screening_id AND a.position = i.position) ORDER BY i.position`, [place.screeningId])).rows,
    }));
    for (const photo of photos) {
      const data = await images.get(`${screeningFolder(place.clinicId, place.screeningId)}/${photo.id}`);
      const answer = await ai.analyse(data, photo.type, language);
      const kept = await inScope(pool, scope, async (db) => {
        const lease = await db.query(`UPDATE analysis_jobs SET locked_until = now() + make_interval(secs => $3) WHERE ${mine}`, [...key, LEASE_SECONDS]);
        if (!lease.rowCount) return false;
        await saveAnswer(db, images, place, photo.position, answer);
        await db.query(
          `INSERT INTO usage_monthly (clinic_id, month, analyses) VALUES ($1, date_trunc('month', now() AT TIME ZONE 'Asia/Almaty')::date, 1)
           ON CONFLICT (clinic_id, month) DO UPDATE SET analyses = usage_monthly.analyses + 1`, [place.clinicId]);
        return true;
      });
      if (!kept) return true;
    }
    await inScope(pool, scope, async (db) => {
      const done = await db.query(`UPDATE analysis_jobs SET state = 'done', locked_until = NULL WHERE ${mine}`, key);
      if (done.rowCount) await finishScreening(db, place);
    });
  } catch (error) {
    const reason = error instanceof AiRefused ? "ai_refused" : error instanceof AiUnavailable ? "ai_unavailable" : "server_error";
    const wait = reason === "ai_refused" && job.attempts >= REFUSED_ATTEMPTS ? undefined : RETRY_SECONDS[job.attempts - 1];
    const message = (error as Error).message.slice(0, 500);
    console.error(JSON.stringify({ event: "analysis_failed", screening: place.screeningId, attempt: job.attempts, retryIn: wait ?? null, message }));
    await inScope(pool, scope, async (db) => {
      const changed = await db.query(`UPDATE analysis_jobs SET state = $3, run_after = now() + make_interval(secs => $4), locked_until = NULL, last_error = $5 WHERE ${mine}`, [...key, wait ? "waiting" : "failed", wait ?? 0, message]);
      if (changed.rowCount && !wait) await db.query("UPDATE screenings SET status = 'failed', problem = $2, finished_at = now() WHERE id = $1", [place.screeningId, reason]);
    });
  }
  return true;
}

const KEEP_DELETED_DAYS = 30;

/** Once a day: old sign-ins, screenings a clinic no longer keeps, and screenings that were deleted a month ago, now for good with their photos. */
export async function cleanUp(pool: pg.Pool, images: ImageStore): Promise<number> {
  const old = await inScope(pool, {}, async (db) => {
    await db.query("SELECT remove_expired_logins(), expire_screenings()");
    return (await db.query("SELECT * FROM screenings_to_remove($1)", [KEEP_DELETED_DAYS])).rows;
  });
  for (const { clinic_id: clinicId, id } of old) {
    await images.removeAll(screeningFolder(clinicId, id));
    await inScope(pool, { clinicId }, async (db) => {
      const { rows } = await db.query("DELETE FROM screenings WHERE id = $1 RETURNING patient_id", [id]);
      await db.query("DELETE FROM patients p WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM screenings s WHERE s.patient_id = p.id)", [rows[0]?.patient_id ?? null]);
    });
  }
  return old.length;
}
