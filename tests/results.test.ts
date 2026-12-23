import { describe, expect, it } from "vitest";
import { interpret, resultLevel, type InferenceResult, type ScreeningStatus } from "@/lib/clinical";
import { mergeFrames } from "@/lib/video";

const entry = (status: ScreeningStatus, probability = 0.3) => ({ status, probability });
const screening = (dr: ScreeningStatus, glaucoma: ScreeningStatus, cataract: ScreeningStatus) => ({ dr: entry(dr), glaucoma: entry(glaucoma), cataract: entry(cataract) });
const t = (key: string) => key;

describe("what the doctor is told", () => {
  it.each<[InferenceResult, string]>([
    [{ screening: screening("negative", "negative", "negative") }, "ok"],
    [{ screening: screening("negative", "uncertain", "negative") }, "check"],
    [{ screening: screening("negative", "uncertain", "positive") }, "risk"],
    [{ photo: { gradable: false, retake: true }, screening: screening("negative", "negative", "negative") }, "ungradable"],
  ])("level %#", (result, level) => expect(resultLevel(result)).toBe(level));

  it("an unreadable photo is never called healthy", () => {
    const seen = interpret({ photo: { gradable: false, retake: true }, screening: screening("negative", "negative", "negative") }, t);
    expect(seen.statusTitle).toBe("ungradableTitle");
  });
});

describe("several video frames", () => {
  const block = (days: number, timeframe: string) => ({ days, urgency: "soon" as const, timeframe, headline: timeframe, actions: [], exams: [] });
  const advice = (by_disease = {}) => ({ urgency: "routine" as const, urgency_label: "", timeframe: "12 months", headline: "", by_disease, general: [], red_flags_title: "", red_flags: [] });
  const clean = { screening: screening("negative", "negative", "negative"), recommendations: advice() };

  it("a sign on one frame out of three is not hidden", () => {
    const sick = { screening: { ...screening("negative", "negative", "negative"), glaucoma: entry("positive", 0.9) }, recommendations: advice({ glaucoma: block(14, "2 weeks") }) };
    const { data } = mergeFrames([clean, sick, clean]);
    expect(data.screening?.glaucoma).toEqual({ status: "uncertain", probability: 0.9 });
    expect(data.recommendations?.timeframe).toBe("2 weeks");
    expect(clean.screening.glaucoma.status).toBe("negative"); // the source is not changed
  });
  it("an unreadable frame does not decide when a readable one exists", () => {
    const { data, index } = mergeFrames([{ gradable: false, screening: screening("uncertain", "uncertain", "uncertain") }, clean]);
    expect(index).toBe(1);
    expect(resultLevel({ screening: data.screening })).toBe("ok");
  });
  it("only unreadable frames give an unreadable result", () => {
    expect(mergeFrames([{ gradable: false, screening: screening("uncertain", "uncertain", "uncertain") }]).data.gradable).toBe(false);
  });
});
