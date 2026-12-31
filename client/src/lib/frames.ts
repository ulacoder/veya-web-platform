// Several video frames of one eye → one answer. The server uses this file too, so both always agree.

import { DISEASE_ORDER, diseaseProbability, diseaseStatus, type Answer, type DiseaseKey, type Urgency } from "./clinical.js";

type FrameAnswer = { probabilities: Record<"dr" | "glaucoma" | "cataract", number>; statuses: Record<"dr" | "glaucoma" | "cataract", string> };

/** Index of the frame whose answer is closest to the per-disease median of all frames (robust to one bad frame). */
function representativeFrame(answers: FrameAnswer[]) {
  const keys = ["dr", "glaucoma", "cataract"] as const;
  const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const med = Object.fromEntries(keys.map((k) => [k, median(answers.map((a) => a.probabilities[k]))])) as Record<(typeof keys)[number], number>;
  let best = 0, bestDist = Infinity;
  answers.forEach((a, i) => {
    const d = keys.reduce((acc, k) => acc + Math.abs(a.probabilities[k] - med[k]), 0);
    if (d < bestDist) { bestDist = d; best = i; }
  });
  const agreement = Object.fromEntries(keys.map((k) => [k, answers.filter((a) => a.statuses[k] === answers[best].statuses[k]).length])) as Record<(typeof keys)[number], number>;
  return { index: best, median: med, agreement };
}

const SEVERITY = { negative: 0, uncertain: 1, positive: 2 };
const URGENCY: Urgency[] = ["routine", "planned", "soon", "urgent", "emergency"];

/** One report from several video frames. The most typical frame is shown, but a sign seen on ANY frame is never hidden:
 *  if another frame saw more of a disease than the typical one, the disease becomes "check needed" with that frame's
 *  numbers and advice. `raised` lists those diseases. */
export function mergeFrames(frames: Answer[]): { index: number; answer: Answer; agreement: Record<DiseaseKey, number>; raised: DiseaseKey[] } {
  const each = <V,>(read: (key: DiseaseKey) => V) => ({ dr: read("dr"), glaucoma: read("glaucoma"), cataract: read("cataract") });
  const { index, agreement } = representativeFrame(frames.map(({ result }) => ({
    probabilities: each((key) => diseaseProbability(result, key)),
    statuses: each((key) => diseaseStatus(result, key)),
  })));
  const typical = frames[index];
  const answer: Answer = { ...typical, result: { ...typical.result, screening: { ...typical.result.screening } } };
  const raised: DiseaseKey[] = [];
  for (const key of DISEASE_ORDER) {
    const severity = ({ result }: Answer) => SEVERITY[diseaseStatus(result, key)];
    const source = [...frames].sort((a, b) => severity(b) - severity(a) || diseaseProbability(b.result, key) - diseaseProbability(a.result, key))[0];
    if (severity(source) <= severity(typical)) continue;
    raised.push(key);
    answer.result = { ...answer.result, [key]: source.result[key], ...(key === "dr" ? { dr_grade: source.result.dr_grade } : {}) };
    answer.result.screening = { ...answer.result.screening, [key]: { ...source.result.screening?.[key], probability: diseaseProbability(source.result, key), status: "uncertain" } };

    const advice = source.recommendations?.by_disease[key];
    if (advice && source.recommendations) {
      const base = answer.recommendations ?? source.recommendations;
      const first = !Object.keys(base.by_disease).length || URGENCY.indexOf(advice.urgency) > URGENCY.indexOf(base.urgency);
      answer.recommendations = {
        ...base,
        by_disease: { ...base.by_disease, [key]: advice },
        ...(first ? { urgency: advice.urgency, urgency_label: source.recommendations.urgency_label, timeframe: advice.timeframe, headline: advice.headline } : {}),
      };
    } else {
      answer.recommendations = undefined; // "come back in 12 months" from the clean frame would contradict the finding
    }
    const finding = source.explanation?.findings.find((item) => item.disease === key);
    if (answer.explanation) {
      const rest = answer.explanation.findings.filter((item) => item.disease !== key);
      answer.explanation = { ...answer.explanation, findings: finding ? [{ ...finding, status: "uncertain" }, ...rest] : rest };
    }
  }
  if (raised.length && answer.explanation) {
    const titles = answer.explanation.findings.filter((item) => item.status !== "negative").map((item) => item.title);
    // The clean frame's summary says that nothing was found, so it cannot stay.
    answer.explanation = { ...answer.explanation, summary: titles.length ? `${titles.join("; ")}.` : "" };
  }
  return { index, answer, agreement, raised };
}
