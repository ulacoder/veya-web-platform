// Screenings kept on the clinic's server, in the shape the screens work with.
import { api } from "@/lib/api";
import { scoreText, type Explanation, type InferenceResult, type Recommendations } from "@/lib/clinical";
import { removeWaiting } from "@/lib/outbox";
import { profileInitials } from "@/lib/profiles";
import { deleteScan, notifyHistory, type Patient } from "@/lib/scans";
import type { Session } from "@/lib/session";

export type Finding = "yes" | "no" | "unsure";
export type Review = { basis: "photo" | "exam"; photoOk: boolean; dr: Finding; drGrade: number | null; glaucoma: Finding; cataract: Finding; comment: string };
export type SavedReview = Review & { id: string; at: string; reviewer: string };

export type ServerScreening = {
  id: string; status: "queued" | "done" | "unreadable" | "failed"; problem: string | null; eye: "OD" | "OS"; age: number | null; notes: string;
  takenAt: string; needsDoctor: boolean | null; result: InferenceResult | null; analysisMs: number | null; imageId: string | null;
  patient: { id: string; name: string; number: string }; author: string; mine: boolean; reviewed: boolean; hidden: boolean;
  // only when one screening is opened
  photoId?: string | null; photos?: number; analysed?: number; ahead?: number; explanation?: Explanation; recommendations?: Recommendations; retake?: boolean; video?: Patient["video"]; reviews?: SavedReview[];
};

export function fromServer(row: ServerScreening): Patient {
  return {
    recordId: row.id, source: "live", status: row.status, problem: row.problem ?? undefined, author: row.author, mine: row.mine, reviewed: row.reviewed, hidden: row.hidden, photo: row.photoId ? `/api/images/${row.photoId}` : undefined, reviews: row.reviews,
    patientId: row.patient.id, name: row.patient.name, id: row.patient.number, initials: profileInitials(row.patient.name), age: row.age === null ? undefined : String(row.age),
    date: "", time: "", scannedAt: row.takenAt, eye: row.eye, notes: row.notes, image: row.imageId ? `/api/images/${row.imageId}` : undefined,
    risk: row.needsDoctor ? "High risk" : "Normal", score: scoreText({ score: "—", result: row.result }), thumb: row.needsDoctor ? "fundus-amber" : "fundus-coral",
    result: row.result, explanation: row.explanation, recommendations: row.recommendations, latencyMs: row.analysisMs || undefined, video: row.video, retake: row.retake || undefined,
  };
}

async function toDataUrl(address: string): Promise<string> {
  const picture = await (await fetch(address)).blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(picture);
  });
}

/** The PDF holds its pictures inside, so a report needs them in full instead of links to the server. */
export async function withPictures(scan: Patient): Promise<Patient> {
  const load = async (picture?: string) => (picture?.startsWith("/api/") ? toDataUrl(picture) : picture);
  const maps = scan.explanation?.heatmaps;
  const map = maps && (maps[scan.explanation?.heatmap_disease ?? "dr"] ?? Object.values(maps)[0]);
  const [image, heatmap] = await Promise.all([load(scan.image), load(scan.explanation?.heatmap ?? map)]);
  return { ...scan, image, explanation: scan.explanation && { ...scan.explanation, heatmap } };
}

export const openScreening = (id: string) => api<ServerScreening>("GET", `/screenings/${id}`);

/** Deletes a screening wherever it is kept: in this browser, in the list of unsent ones, or on the clinic's server. */
export async function removeScan(scan: Patient, session: Session): Promise<boolean> {
  if (session.mode === "demo") return deleteScan(scan);
  try {
    if (scan.status === "waiting" || scan.status === "refused") await removeWaiting(scan.recordId!);
    else await api("DELETE", `/screenings/${scan.recordId}`);
  } catch { return false; }
  notifyHistory();
  return true;
}
