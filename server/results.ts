// Saves what the AI answered. Used by the queue and by the import of old browser history.
import { randomUUID } from "node:crypto";
import { diseaseStatus, isHighRisk } from "../client/src/lib/clinical.js";
import { combine } from "./ai.js";
import type { Db } from "./db.js";
import { imageType, screeningFolder, type ImageStore } from "./images.js";
import { sha256 } from "./secrets.js";

export type Place = { clinicId: string; screeningId: string };
export type ImageRow = { id: string; kind: "photo" | "preview" | "heatmap"; position: number; disease?: string; type: string; data: Buffer };

/** Writes the file first: a row in the database never points to a missing photo. */
export async function saveImage(db: Db, images: ImageStore, { clinicId, screeningId }: Place, { id, kind, position, disease, type, data }: ImageRow) {
  await images.put(`${screeningFolder(clinicId, screeningId)}/${id}`, data);
  await db.query(
    "INSERT INTO screening_images (clinic_id, id, screening_id, kind, position, disease, content_type, bytes, sha256) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
    [clinicId, id, screeningId, kind, position, disease ?? null, type, data.length, sha256(data)]);
}

export function fromDataUrl(value: unknown): { type: string; data: Buffer } | null {
  const encoded = typeof value === "string" ? /^data:image\/\w+;base64,([A-Za-z0-9+/=]+)$/.exec(value)?.[1] : undefined;
  const data = encoded ? Buffer.from(encoded, "base64") : null;
  const type = data && imageType(data);
  return data && type ? { type, data } : null;
}

type Raw = Record<string, unknown> & { explanation?: { heatmap?: unknown; heatmap_disease?: string; heatmaps?: Record<string, unknown> } };
export type AiResult = { raw: Raw; model: string; version: string; thresholds: unknown; durationMs: number };

/** Heatmaps come inside the answer as text. They become files, so that the table stays small and backups stay fast. */
export async function saveAnswer(db: Db, images: ImageStore, place: Place, position: number, { raw, model, version, thresholds, durationMs }: AiResult) {
  const { heatmap, heatmaps, ...explanation } = raw.explanation ?? {};
  const main = raw.explanation?.heatmap_disease;
  const maps = heatmaps ?? (main && heatmap ? { [main]: heatmap } : {});
  const links: Record<string, string> = {};
  for (const [disease, value] of Object.entries(maps)) {
    const picture = fromDataUrl(value);
    if (!picture || !["dr", "glaucoma", "cataract"].includes(disease)) continue;
    const id = randomUUID();
    await saveImage(db, images, place, { id, kind: "heatmap", position, disease, ...picture });
    links[disease] = `/api/images/${id}`;
  }
  const light = raw.explanation ? { ...raw, explanation: { ...explanation, ...(Object.keys(links).length ? { heatmaps: links } : {}) } } : raw;
  await db.query(
    "INSERT INTO ai_results (clinic_id, screening_id, position, model, model_version, thresholds, raw, duration_ms) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
    [place.clinicId, place.screeningId, position, model, version, JSON.stringify(thresholds), JSON.stringify(light), durationMs]);
}

/** Combines the saved answers and closes the screening. */
export async function finishScreening(db: Db, { screeningId }: Place): Promise<void> {
  const { rows } = await db.query(`SELECT position, raw, duration_ms AS "durationMs" FROM ai_results WHERE screening_id = $1 ORDER BY position`, [screeningId]);
  const total = rows.reduce((sum, row) => sum + row.durationMs, 0);
  const seen = combine(rows);
  if ("unreadable" in seen) {
    await db.query("UPDATE screenings SET status = 'unreadable', problem = $2, analysis_ms = $3, finished_at = now() WHERE id = $1", [screeningId, seen.unreadable, total]);
    return;
  }
  const { result } = seen.answer;
  await db.query(
    `UPDATE screenings SET status = 'done', problem = NULL, needs_doctor = $2, dr = $3, glaucoma = $4, cataract = $5, result = $6, main_photo = $7, analysis_ms = $8, finished_at = now() WHERE id = $1`,
    [screeningId, isHighRisk(result), diseaseStatus(result, "dr"), diseaseStatus(result, "glaucoma"), diseaseStatus(result, "cataract"), JSON.stringify(result), seen.mainPhoto, total]);
}
