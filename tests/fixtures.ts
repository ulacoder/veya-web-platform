import type { ScreeningStatus } from "@/lib/clinical";

type Seen = [ScreeningStatus, number];
const block = (urgency: string, timeframe: string) => ({ urgency, timeframe, headline: `visit ${timeframe}`, actions: [], exams: [] });
const ADVICE = { dr: block("soon", "in 1 month"), glaucoma: block("soon", "in 2 weeks"), cataract: block("planned", "in 3 months") };

/** A /predict response in the shape of veya-ai-server main.py v2_response + explain.explain. */
export function response({ dr = ["negative", 0.05], glaucoma = ["negative", 0.1], cataract = ["negative", 0.02], grade = 0, ...extra }: { dr?: Seen; glaucoma?: Seen; cataract?: Seen; grade?: number; [key: string]: unknown } = {}) {
  const seen = { dr, glaucoma, cataract };
  const keys = ["dr", "glaucoma", "cataract"] as const;
  const flagged = keys.filter((key) => seen[key][0] !== "negative");
  const flag = (key: (typeof keys)[number]) => ({ probability: seen[key][1], positive: seen[key][0] === "positive" });
  const first = flagged[0] ? ADVICE[flagged[0]] : block("routine", "in 12 months");
  return {
    model: "test",
    result: { dr_grade: { class: grade, confidence: 0.95, probabilities: [0, 1, 2, 3, 4].map((i) => (i === grade ? 0.95 : 0.0125)) }, dr: flag("dr"), glaucoma: flag("glaucoma"), cataract: flag("cataract") },
    screening: Object.fromEntries(keys.map((key) => [key, { status: seen[key][0], probability: seen[key][1], threshold: 0.4 }])),
    explanation: { summary: flagged.length ? `found: ${flagged.join()}` : "nothing found", findings: keys.map((key) => ({ disease: key, name: key, status: seen[key][0], title: `${key} ${seen[key][0]}`, evidence: [] })) },
    recommendations: { ...first, urgency_label: first.urgency, by_disease: Object.fromEntries(flagged.map((key) => [key, ADVICE[key]])), general: [], red_flags_title: "", red_flags: [] },
    ...extra,
  };
}
