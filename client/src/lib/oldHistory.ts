// Before there was a server, every browser kept its own history. It can be moved into the clinic's account.
import { api, ApiError, isTemporary } from "@/lib/api";
import type { Language } from "@/lib/i18n";
import { readProfiles } from "@/lib/profiles";
import { notifyHistory, readSavedScans, scanKey, writeScans, type Patient } from "@/lib/scans";

export type OldHistory = { owner: string; name: string; count: number };

export const findOldHistory = (): OldHistory[] => readProfiles().map(({ id, name }) => ({ owner: id, name, count: readSavedScans(id).length })).filter(({ count }) => count > 0);

const send = (scan: Patient, language: Language) => api("POST", "/screenings/import", {
  recordId: scanKey(scan), patient: { name: scan.name, number: scan.id }, eye: scan.eye, language, takenAt: scan.scannedAt, notes: scan.notes ?? "",
  age: scan.age && Number(scan.age) <= 130 ? Number(scan.age) : undefined, result: scan.result, explanation: scan.explanation, recommendations: scan.recommendations,
  retake: Boolean(scan.retake), latencyMs: scan.latencyMs, preview: scan.image,
});

/** Moves the screenings one by one. Only what the server has confirmed leaves this browser. */
export async function moveOldHistory(owner: string, language: Language): Promise<{ moved: number; left: number }> {
  let moved = 0;
  for (const scan of readSavedScans(owner)) {
    try { await send(scan, language); }
    catch (error) {
      if (isTemporary(error) || (error as ApiError).status === 401) break;
      continue; // a record without a result cannot be moved, the ones after it can
    }
    writeScans(readSavedScans(owner).filter((item) => scanKey(item) !== scanKey(scan)), owner);
    moved++;
  }
  notifyHistory();
  return { moved, left: readSavedScans(owner).length };
}
