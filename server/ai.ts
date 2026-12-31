// Talks to the AI server (repository veya-ai-model) and reads its answers.
import { readAnswer, type Answer, type DiseaseKey, type PhotoProblem } from "../client/src/lib/clinical.js";
import { mergeFrames } from "../client/src/lib/frames.js";
import { sha256 } from "./secrets.js";

/** The server is away, asleep or overloaded: worth asking again later. */
export class AiUnavailable extends Error {}
/** The server answered that it cannot work with this photo. */
export class AiRefused extends Error {}

export type AiClient = ReturnType<typeof createAiClient>;
type Card = { version: string; thresholds: Record<string, unknown> };

export function createAiClient(url: string, timeoutMs = 180_000) {
  let card: { value: Card; at: number } | null = null;

  /** The model's own description. Its hash tells apart two versions that carry the same name. */
  async function modelCard(): Promise<Card> {
    if (card && Date.now() - card.at < 10 * 60_000) return card.value;
    const response = await fetch(new URL("/model", url), { signal: AbortSignal.timeout(90_000) }).catch((error: Error) => { throw new AiUnavailable(error.message); });
    if (!response.ok) throw new AiUnavailable(`/model answered ${response.status}`);
    const body = (await response.json()) as Record<string, unknown>;
    card = { value: { version: sha256(JSON.stringify(body)).slice(0, 12), thresholds: { thresholds: body.thresholds, doubt_zones: body.doubt_zones } }, at: Date.now() };
    return card.value;
  }

  return {
    /** Also wakes a sleeping AI server up before the first photo of the day. */
    isReady: () => modelCard().then(() => true, () => false),
    async analyse(photo: Buffer, type: string, language: string): Promise<{ raw: Record<string, unknown>; model: string; durationMs: number } & Card> {
      const { version, thresholds } = await modelCard();
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(photo)], { type }), "photo.jpg"); // no patient data leaves with the photo
      const started = Date.now();
      const response = await fetch(new URL(`/predict?lang=${language}`, url), { method: "POST", body: form, signal: AbortSignal.timeout(timeoutMs) }).catch((error: Error) => { throw new AiUnavailable(error.message); });
      if (response.status >= 500 || response.status === 429) throw new AiUnavailable(`/predict answered ${response.status}`);
      if (!response.ok) throw new AiRefused(`/predict answered ${response.status}`);
      const raw = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      if (!raw || !readAnswer(raw)) throw new AiRefused("the answer is incomplete");
      return { raw, model: String(raw.model ?? "unknown"), durationMs: Date.now() - started, version, thresholds };
    },
  };
}

export type Combined = { answer: Answer; mainPhoto: number; video?: { frames: number; agreement: Record<DiseaseKey, number>; raised: DiseaseKey[] } } | { unreadable: PhotoProblem };

/** One result out of the answers for all photos of a screening, by the same rules as on the screen. */
export function combine(answers: { position: number; raw: unknown }[]): Combined {
  const readable: { position: number; answer: Answer }[] = [];
  let problem: PhotoProblem = "other";
  for (const { position, raw } of answers) {
    const seen = readAnswer(raw);
    if (seen && "unreadable" in seen) problem = seen.unreadable;
    else if (seen) readable.push({ position, answer: seen });
  }
  if (!readable.length) return { unreadable: problem };
  if (answers.length === 1) return { answer: readable[0].answer, mainPhoto: readable[0].position };
  const { answer, index, agreement, raised } = mergeFrames(readable.map((item) => item.answer));
  return { answer, mainPhoto: readable[index].position, video: { frames: readable.length, agreement, raised } };
}
