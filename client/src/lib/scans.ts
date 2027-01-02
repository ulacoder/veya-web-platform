// Saved screenings of the signed-in doctor.
import { scoreText, diseaseValue, type Explanation, type InferenceResult, type Recommendations } from "@/lib/clinical";
import type { SavedReview } from "@/lib/clinicScans";
import { storeScans, type SaveOutcome } from "@/lib/history";
import { localeFor, type Language, type T } from "@/lib/i18n";
import { ACTIVE_PROFILE_KEY } from "@/lib/profiles";

export type Patient = {
  name: string;
  id: string;
  date: string;
  time: string;
  risk: "High risk" | "Normal";
  score: string;
  eye: "OD" | "OS";
  initials: string;
  thumb: string;
  source?: "live" | "demo";
  recordId?: string;
  scannedAt?: string;
  age?: string;
  notes?: string;
  image?: string;
  result?: InferenceResult | null;
  explanation?: Explanation;
  recommendations?: Recommendations;
  latencyMs?: number;
  video?: { frames: number; agreement: Record<string, number>; raised?: ("dr" | "glaucoma" | "cataract")[] };
  retake?: boolean; // the AI suggests a better photo, the result is still valid
  hidden?: boolean; // comparison mode: the AI has answered, but the doctor has to answer first
  photo?: string; // the photo in full, only in an opened clinic screening
  // Only in a clinic. "waiting": not sent yet, "refused": the server does not take it, the rest are states of the server.
  status?: "waiting" | "refused" | "queued" | "done" | "unreadable" | "failed";
  problem?: string;
  patientId?: string;
  author?: string;
  mine?: boolean;
  reviewed?: boolean;
  reviews?: SavedReview[];
};

const HISTORY_STORAGE_KEY_BASE = "veya_scan_history";

function profileHistoryKey(owner = localStorage.getItem(ACTIVE_PROFILE_KEY)) { return `${HISTORY_STORAGE_KEY_BASE}_${owner || "guest"}`; }

export function scanKey(scan: Patient) { return scan.recordId || `${scan.id}|${scan.scannedAt || `${scan.date} ${scan.time}`}`; }

export function readSavedScans(owner?: string): Patient[] {
  try {
    const saved = JSON.parse(localStorage.getItem(profileHistoryKey(owner)) || "[]");
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

export function notifyHistory() { window.dispatchEvent(new Event("veya-history-updated")); }

/** Writes the history. When the browser storage is full only pictures of old scans are given up, never a record. */
export function writeScans(scans: Patient[], owner?: string): SaveOutcome {
  return storeScans(scans, (json) => localStorage.setItem(profileHistoryKey(owner), json));
}

/** "owner" is the doctor who started the analysis: another one may have signed in since. */
export function saveScan(scan: Patient, owner?: string): SaveOutcome {
  const outcome = writeScans([scan, ...readSavedScans(owner).filter((item) => scanKey(item) !== scanKey(scan))], owner);
  if (outcome !== "failed") notifyHistory();
  return outcome;
}

export function deleteScan(scan: Patient): boolean {
  if (scan.source !== "live") return false;
  const key = scanKey(scan);
  const outcome = writeScans(readSavedScans().filter((item) => scanKey(item) !== key));
  notifyHistory();
  return outcome !== "failed";
}

export function demoPatients(): Patient[] {
  const at = (daysAgo: number, hours: number, minutes: number) => { const date = new Date(); date.setDate(date.getDate() - daysAgo); date.setHours(hours, minutes, 0, 0); return date.toISOString(); };
  return [
    { name: "Aigerim Sadykova", id: "VE-24081", date: "Today", time: "09:42", scannedAt: at(0, 9, 42), risk: "High risk", score: "78%", eye: "OD", initials: "AS", thumb: "fundus-amber", source: "demo", age: "58", latencyMs: 27_900, result: { dr_grade: { class: 2, confidence: 0.78, probabilities: [0.07, 0.11, 0.78, 0.03, 0.01] }, glaucoma: { probability: 0.18, positive: false }, cataract: { probability: 0.09, positive: false } } },
    { name: "Timur Bekov", id: "VE-24079", date: "Today", time: "08:56", scannedAt: at(0, 8, 56), risk: "Normal", score: "94%", eye: "OS", initials: "TB", thumb: "fundus-coral", source: "demo", age: "44", latencyMs: 26_300, result: { dr_grade: { class: 0, confidence: 0.94, probabilities: [0.94, 0.04, 0.01, 0.005, 0.005] }, glaucoma: { probability: 0.06, positive: false }, cataract: { probability: 0.04, positive: false } } },
    { name: "Madina Omarova", id: "VE-24076", date: "Yesterday", time: "16:20", scannedAt: at(1, 16, 20), risk: "Normal", score: "89%", eye: "OD", initials: "MO", thumb: "fundus-violet", source: "demo", age: "37", latencyMs: 29_800, result: { dr_grade: { class: 0, confidence: 0.89, probabilities: [0.89, 0.07, 0.03, 0.005, 0.005] }, glaucoma: { probability: 0.11, positive: false }, cataract: { probability: 0.05, positive: false } } },
    { name: "Rustam Ilyasov", id: "VE-24072", date: "Yesterday", time: "11:08", scannedAt: at(1, 11, 8), risk: "High risk", score: "67%", eye: "OS", initials: "RI", thumb: "fundus-blue", source: "demo", age: "63", latencyMs: 29_500, result: { dr_grade: { class: 0, confidence: 0.67, probabilities: [0.67, 0.2, 0.1, 0.02, 0.01] }, glaucoma: { probability: 0.74, positive: true }, cataract: { probability: 0.22, positive: false } } },
  ];
}

export function scanWhen(scan: Patient, language: Language, t: T) {
  if (!scan.scannedAt) return `${scan.date}, ${scan.time}`;
  const date = new Date(scan.scannedAt);
  if (Number.isNaN(date.getTime())) return `${scan.date}, ${scan.time}`;
  const time = date.toLocaleTimeString(localeFor(language), { hour: "2-digit", minute: "2-digit", hourCycle: language === "en" ? undefined : "h23" });
  const today = new Date();
  const yesterday = new Date(); yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return `${t("todayWord")}, ${time}`;
  if (date.toDateString() === yesterday.toDateString()) return `${t("yesterdayWord")}, ${time}`;
  return `${date.toLocaleDateString(localeFor(language), { day: "numeric", month: "short", year: "numeric" })}, ${time}`;
}

export function exportScansCsv(scans: Patient[], language: Language, t: T) {
  const rows = [
    ["Patient", "Patient ID", "Age", "Date", "Eye", "Risk", "AI confidence", "DR grade", "Glaucoma", "Cataract", "Analysis time, s", "Notes", "Source"],
    ...scans.map((scan) => [scan.name, scan.id, scan.age || "", scanWhen(scan, language, t), scan.eye, (scan.status ?? "done") !== "done" || scan.hidden ? "" : scan.risk, scoreText(scan), scan.result?.dr_grade ? String(scan.result.dr_grade.class) : "", scan.result ? `${diseaseValue(scan.result, "glaucoma")}%` : "", scan.result ? `${diseaseValue(scan.result, "cataract")}%` : "", scan.latencyMs ? (scan.latencyMs / 1000).toFixed(1) : "", scan.notes || "", scan.source === "live" ? "Live" : "Demo"]),
  ];
  const csv = rows.map((row) => row.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(",")).join("\r\n");
  // BOM so Excel opens Cyrillic text correctly.
  const url = URL.createObjectURL(new Blob(["﻿", csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `veya-scan-history-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
