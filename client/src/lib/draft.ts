// A running analysis is kept in this browser (IndexedDB) until its answer is saved. If the phone unloads the page or
// someone reloads it, the analysis starts again by itself with the same photo and patient.

export type Draft = {
  recordId: string; owner: string; savedAt: number;
  form: { name: string; age: string; id: string; notes: string };
  eye: "OS" | "OD"; fileName: string; file: File;
  video?: { frames: { file: File; preview: string; time: number; score: number }[]; duration: number; picked: number[] };
};

const STORE = "running";
const DAY = 86_400_000;

function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("veya", 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE, { keyPath: "recordId" });
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(STORE, mode);
      const request = work(tx.objectStore(STORE));
      tx.oncomplete = () => { db.close(); resolve(request.result); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}

const lockName = (recordId: string) => `veya-analysis-${recordId}`;

// Every function is best effort: in a private window without IndexedDB the analysis still works, it just cannot be resumed.
export const saveDraft = (draft: Draft) => run("readwrite", (store) => store.put(draft)).then(() => undefined, () => undefined);
export const removeDraft = (recordId: string) => run("readwrite", (store) => store.delete(recordId)).then(() => undefined, () => undefined);

export async function removeDrafts(owner: string) {
  const drafts = await run<Draft[]>("readonly", (store) => store.getAll()).catch(() => []);
  await Promise.all(drafts.filter((draft) => draft.owner === owner).map((draft) => removeDraft(draft.recordId)));
}

/** The analysis this account left unfinished, unless it is still running in another browser tab. */
export async function findDraft(owner: string): Promise<Draft | null> {
  const drafts = await run<Draft[]>("readonly", (store) => store.getAll()).catch(() => []);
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
