import { describe, expect, it } from "vitest";
import { diseaseStatus, interpret, isHighRisk, leadingScore, readAnswer, scoreText, type Answer } from "@/lib/clinical";
import { buildReportDefinition } from "@/lib/report";
import { mergeFrames } from "@/lib/frames";
import { response } from "./fixtures";

const read = (raw: unknown) => readAnswer(raw) as Answer;
const t = (key: string) => key;

describe("a sign seen in one video frame", () => {
  const clean = () => read(response());

  it("is not hidden by the clean frames", () => {
    const { answer, raised, agreement } = mergeFrames([clean(), read(response({ glaucoma: ["positive", 0.9] })), clean()]);
    expect(raised).toEqual(["glaucoma"]);
    expect(agreement.glaucoma).toBe(2);
    expect(isHighRisk(answer.result)).toBe(true);
    expect(interpret(answer.result, t).statusTitle).toBe("uncertainTitle");
    expect(answer.recommendations?.timeframe).toBe("in 2 weeks");
    expect(answer.explanation?.summary).toBe("glaucoma positive.");
  });
  it("brings the retinopathy stage of the same frame", () => {
    const { answer } = mergeFrames([clean(), read(response({ dr: ["positive", 0.97], grade: 3 })), clean()]);
    expect(diseaseStatus(answer.result, "dr")).toBe("uncertain");
    expect(answer.result.dr_grade?.class).toBe(3);
    expect(leadingScore(answer.result)).toEqual({ disease: "dr", value: 97 });
  });
  it("keeps every disease when several frames differ", () => {
    const { answer, raised } = mergeFrames([clean(), clean(), read(response({ cataract: ["positive", 0.9] })), read(response({ glaucoma: ["uncertain", 0.4] })), clean()]);
    expect(raised).toEqual(["glaucoma", "cataract"]);
    expect(Object.keys(answer.recommendations!.by_disease).sort()).toEqual(["cataract", "glaucoma"]);
    expect(answer.recommendations?.urgency).toBe("soon");
  });
  it("never leaves the advice of the clean frame when the other one has none", () => {
    const { answer } = mergeFrames([clean(), read(response({ glaucoma: ["positive", 0.9], recommendations: undefined })), clean()]);
    expect(answer.recommendations).toBeUndefined();
  });
  it("changes nothing when all frames agree, and does not touch the frames", () => {
    const frames = [clean(), clean()];
    const before = JSON.stringify(frames);
    const { answer, raised } = mergeFrames(frames);
    expect(raised).toEqual([]);
    expect(answer).toEqual(frames[0]);
    expect(JSON.stringify(frames)).toBe(before);
  });
  it("works with servers that send only the older flags", () => {
    const old = (positive: boolean) => read({ result: { dr_grade: { class: 0, confidence: 1, probabilities: [1, 0, 0, 0, 0] }, glaucoma: { probability: positive ? 0.8 : 0.1, positive }, cataract: { probability: 0, positive: false } } });
    expect(diseaseStatus(mergeFrames([old(false), old(true), old(false)]).answer.result, "glaucoma")).toBe("uncertain");
  });
});

describe("the percentage next to the risk", () => {
  it("belongs to the disease that was found, not to the retinopathy grade", () => {
    const { result } = read(response({ glaucoma: ["positive", 0.62] })); // the grade 0 confidence is 95%
    expect(scoreText({ score: "95%", result })).toBe("62%");
    expect(scoreText({ score: "95%", result }, t)).toBe("glaucomaName 62%");
  });
  it("prefers a found disease to an inconclusive one", () => {
    expect(leadingScore(read(response({ dr: ["uncertain", 0.7], cataract: ["positive", 0.6] })).result)).toEqual({ disease: "cataract", value: 60 });
  });
  it("for a clean eye is what the highest disease probability leaves", () => {
    expect(scoreText({ score: "95%", result: read(response()).result }, t)).toBe("90%");
  });
  it("falls back to the stored text when a record has no result", () => {
    expect(scoreText({ score: "88%" })).toBe("88%");
  });
  it("is the same in the PDF report", () => {
    const { result } = read(response({ glaucoma: ["positive", 0.62] }));
    const pdf = JSON.stringify(buildReportDefinition({ name: "A", id: "1", eye: "OD", risk: "High risk", score: "95%", date: "", time: "", result }, "en", t, {}).content);
    expect(pdf).toContain("glaucomaName 62%");
  });
});

describe("the server's answer", () => {
  it.each(["too_dark", "too_bright", "flat", "blurry", "not_retina"])("an unreadable photo (%s) is never a result", (reason) => {
    expect(readAnswer(response({ quality: { ok: false, reason } }))).toEqual({ unreadable: reason });
  });
  it("an unreadable photo without a known reason or without a result is still unreadable", () => {
    expect(readAnswer({ quality: { ok: false, reason: null } })).toEqual({ unreadable: "other" });
  });
  it("a good photo and an old server without the field give a result", () => {
    for (const extra of [{}, { quality: { ok: true, reason: null } }, { quality: null }]) expect(read(response(extra)).result.screening?.dr?.status).toBe("negative");
  });
  it("the older retake hint is a warning, the result stays", () => {
    const seen = read(response({ quality_hint: { retake_suggested: true } }));
    expect(seen.retake).toBe(true);
    expect(seen.result.screening).toBeDefined();
  });
  it("a missing disease is not reported as healthy", () => {
    const { result } = response();
    for (const raw of [null, "", {}, { result: {} }, { result: { dr_grade: result.dr_grade } }, { screening: { dr: { status: "negative", probability: 0.1 } } }]) expect(readAnswer(raw)).toBeNull();
  });
  it("incomplete explanation texts are dropped instead of crashing the screen", () => {
    const seen = read(response({ explanation: { summary: "x" }, recommendations: { headline: "x" } }));
    expect(seen.explanation).toBeUndefined();
    expect(seen.recommendations).toBeUndefined();
  });
});
