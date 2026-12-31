// A screening made in a clinic is written to this device first and then sent, so a lost connection never loses it.
// It leaves the device only after the server has the record and every photo.
import { api, ApiError, isTemporary } from "@/lib/api";
import type { Language } from "@/lib/i18n";
import { inStore } from "@/lib/idb";
import { notifyHistory } from "@/lib/scans";
import type { ClinicSession } from "@/lib/session";

export type NewScreening = { patient: { id: string; name: string; number?: string }; eye: "OD" | "OS"; age?: number; notes: string; language: Language; takenAt: string; consent: true; deviceId?: string };
export type Waiting = {
  id: string; userId: string; clinicId: string; body: NewScreening;
  photos: { file: Blob; preview: string }[];
  refused?: string; // why the server will never take it
};
type Owner = Pick<ClinicSession, "id" | "clinicId">;

const memory = new Map<string, Waiting>(); // a private window may have no IndexedDB
const store = <T,>(work: (box: IDBObjectStore) => IDBRequest<T>, mode: IDBTransactionMode = "readwrite") => inStore("outbox", mode, work);

export async function putWaiting(item: Waiting) {
  await store((box) => box.put(item)).catch(() => memory.set(item.id, item));
  void navigator.storage?.persist?.(); // asks the browser not to clear these photos when the phone runs out of space
}
export const removeWaiting = async (id: string) => { memory.delete(id); await store((box) => box.delete(id)).catch(() => undefined); };

/** What this person still has to send to this clinic, oldest first. Another colleague's screenings on a shared phone stay theirs. */
export async function readWaiting({ id, clinicId }: Owner): Promise<Waiting[]> {
  const saved = await store<Waiting[]>((box) => box.getAll(), "readonly").catch(() => []);
  return [...saved, ...memory.values()].filter((item) => item.userId === id && item.clinicId === clinicId).sort((a, b) => a.body.takenAt.localeCompare(b.body.takenAt));
}

const blobOf = async (dataUrl: string) => (await fetch(dataUrl)).blob();

async function send({ id, body, photos }: Waiting): Promise<void> {
  await api("PUT", `/screenings/${id}`, { ...body, photos: photos.length });
  for (const [index, { file, preview }] of photos.entries()) {
    await api("PUT", `/screenings/${id}/photo/${index}`, file);
    await api("PUT", `/screenings/${id}/preview/${index}`, await blobOf(preview));
  }
  await api("POST", `/screenings/${id}/analyse`);
}

async function sendAll(owner: Owner): Promise<void> {
  for (const item of await readWaiting(owner)) {
    if (item.refused) continue;
    try {
      await send(item);
      await removeWaiting(item.id);
    } catch (error) {
      if (error instanceof ApiError && error.code === "deleted") { await removeWaiting(item.id); continue; }
      if (isTemporary(error) || (error as ApiError).status === 401) return; // the others would fail as well
      await putWaiting({ ...item, refused: (error as ApiError).code });
    }
    notifyHistory();
  }
}

let running: Promise<void> | null = null;
/** Sends everything that waits. One at a time, also when several tabs are open. */
export function sendWaiting(owner: Owner): Promise<void> {
  const work = async () => { if (navigator.locks) await navigator.locks.request("veya-outbox", () => sendAll(owner)); else await sendAll(owner); };
  running ??= work().finally(() => { running = null; });
  return running;
}
