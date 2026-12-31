// A running analysis is kept in this browser (IndexedDB) until its answer is saved. If the phone unloads the page or
// someone reloads it, the analysis starts again by itself with the same photo and patient.
import { inStore } from "@/lib/idb";

export type Draft = {
  recordId: string; owner: string; savedAt: number;
  form: { name: string; age: string; id: string; notes: string };
  eye: "OS" | "OD"; fileName: string; file: File;
  video?: { frames: { file: File; preview: string; time: number; score: number }[]; duration: number; picked: number[] };
};

const DAY = 86_400_000;

const lockName = (recordId: string) => `veya-analysis-${recordId}`;

// Every function is best effort: in a private window without IndexedDB the analysis still works, it just cannot be resumed.
export const saveDraft = (draft: Draft) => inStore("running", "readwrite", (store) => store.put(draft)).then(() => undefined, () => undefined);
export const removeDraft = (recordId: string) => inStore("running", "readwrite", (store) => store.delete(recordId)).then(() => undefined, () => undefined);

/** The analysis this account left unfinished, unless it is still running in another browser tab. */
export async function findDraft(owner: string): Promise<Draft | null> {
  const drafts = await inStore<Draft[]>("running", "readonly", (store) => store.getAll()).catch(() => []);
  const held = new Set((await navigator.locks?.query().catch(() => null))?.held?.map((lock) => lock.name));
  for (const draft of drafts.filter((item) => Date.now() - item.savedAt > DAY)) void removeDraft(draft.recordId);
  return drafts.filter((draft) => draft.owner === owner && Date.now() - draft.savedAt <= DAY && !held.has(lockName(draft.recordId))).sort((a, b) => b.savedAt - a.savedAt)[0] ?? null;
}

/** Marks the analysis as running in this tab. The browser releases the mark itself if the page is closed. */
export function holdDraft(recordId: string): () => void {
  let release = () => {};
  const until = new Promise<void>((resolve) => { release = resolve; });
  void navigator.locks?.request(lockName(recordId), () => until).catch(() => undefined);
  return release;
}
