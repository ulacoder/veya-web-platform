// One screening in a clinic: saved on this device, sent to the server, and watched until the AI has answered.
import { ApiError, isTemporary } from "@/lib/api";
import { openScreening, type ServerScreening } from "@/lib/clinicScans";
import { readWaiting, sendWaiting } from "@/lib/outbox";
import type { ClinicSession } from "@/lib/session";

export type Progress = { state: "sending" | "offline" | "queued"; analysed: number; photos: number; ahead: number };
const ASK_EVERY_MS = 2_500;

/** Follows the screening until there is an answer. Stopping to watch does not stop the analysis. */
export async function watchScreening(id: string, session: ClinicSession, signal: AbortSignal, onProgress: (progress: Progress) => void): Promise<ServerScreening> {
  const pause = () => new Promise<void>((resolve) => { const timer = setTimeout(resolve, ASK_EVERY_MS); signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true }); });
  for (;;) {
    const waiting = (await readWaiting(session)).find((item) => item.id === id);
    if (signal.aborted) throw new DOMException("not watched any more", "AbortError");
    if (waiting?.refused) throw new ApiError(400, waiting.refused);
    if (waiting) {
      onProgress({ state: navigator.onLine === false ? "offline" : "sending", analysed: 0, photos: waiting.photos.length, ahead: 0 });
      await sendWaiting(session).catch(() => undefined);
      if (signal.aborted || !(await readWaiting(session)).some((item) => item.id === id)) continue; // sent: ask for the answer at once
      onProgress({ state: "offline", analysed: 0, photos: waiting.photos.length, ahead: 0 });
    } else {
      try {
        const screening = await openScreening(id);
        if (screening.status !== "queued") return screening;
        onProgress({ state: "queued", analysed: screening.analysed ?? 0, photos: screening.photos ?? 1, ahead: screening.ahead ?? 0 });
      } catch (error) {
        if (!isTemporary(error)) throw error;
      }
    }
    await pause();
  }
}
