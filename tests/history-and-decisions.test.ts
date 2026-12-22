import { describe, expect, it } from "vitest";
import { makeBackup, mergeScans, parseBackup } from "@/lib/backup";
import { diseaseStatus, isHighRisk, type InferenceResult } from "@/lib/clinical";
import { representativeFrame } from "@/lib/video";

const scan = (recordId: string, scannedAt: string) => ({ recordId, id: recordId, name: "Test", scannedAt });
const key = (s: { recordId: string }) => s.recordId;

describe("history backup", () => {
  it("restores exactly what was saved", () => {
    const scans = [scan("a", "2026-12-01T10:00:00Z")];
    expect(parseBackup(makeBackup(scans))).toEqual(scans);
  });
  it("rejects a file that is not a backup", () => {
    for (const text of ["{}", "[]", "oops", '{"format":"veya-history","version":1,"scans":[{"id":5}]}']) expect(() => parseBackup(text)).toThrow();
  });
  it("adds only missing scans, newest first", () => {
    const { scans, added } = mergeScans([scan("a", "2026-12-01T10:00:00Z")], [scan("a", "2026-12-01T10:00:00Z"), scan("b", "2026-12-02T10:00:00Z")], key);
    expect(added).toBe(1);
    expect(scans.map(key)).toEqual(["b", "a"]);
  });
});

describe("decisions", () => {
  const result = (status: "positive" | "negative" | "uncertain"): InferenceResult => ({ screening: { dr: { probability: 0.1, status: "negative" }, glaucoma: { probability: 0.4, status }, cataract: { probability: 0.1, status: "negative" } } });
  it("sends an uncertain answer to a doctor, never shows it as healthy", () => {
    expect(diseaseStatus(result("uncertain"), "glaucoma")).toBe("uncertain");
    expect(isHighRisk(result("uncertain"))).toBe(true);
    expect(isHighRisk(result("negative"))).toBe(false);
  });
  it("one bad video frame does not decide", () => {
    const answer = (g: number) => ({ probabilities: { dr: 0.1, glaucoma: g, cataract: 0.1 }, statuses: { dr: "negative", glaucoma: g > 0.5 ? "positive" : "negative", cataract: "negative" } });
    const { index, agreement } = representativeFrame([answer(0.1), answer(0.95), answer(0.15)]);
    expect(index).not.toBe(1);
    expect(agreement.glaucoma).toBe(2);
  });
});
