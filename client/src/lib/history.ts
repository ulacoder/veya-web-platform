// Fits the scan history into the browser storage. Only pictures may be given up for space, never a patient's record.
import type { Explanation } from "./clinical";

type Stored = { image?: string; explanation?: Explanation };
/** "trimmed": everything is saved, but pictures of older scans were removed. "failed": nothing was written. */
export type SaveOutcome = "saved" | "trimmed" | "failed";

/** Heat maps go first, then photos; the oldest scans first (they are last in the list), the newest scan at the very end. */
function dropPictures<T extends Stored>(scans: T[]): T[] | null {
  const hasMaps = ({ explanation }: T) => Boolean(explanation?.heatmap || explanation?.heatmaps);
  const steps: [(scan: T) => boolean, (scan: T) => T][] = [
    [hasMaps, (scan) => ({ ...scan, explanation: { ...scan.explanation!, heatmap: undefined, heatmaps: undefined } })],
    [(scan) => Boolean(scan.image), (scan) => ({ ...scan, image: undefined })],
  ];
  for (const newest of [false, true]) {
    for (const [has, drop] of steps) {
      const found = scans.map((scan, index) => (has(scan) && (index === 0) === newest ? index : -1)).filter((index) => index >= 0);
      if (!found.length) continue;
      const chosen = new Set(found.slice(-Math.ceil(found.length / 3)));
      return scans.map((scan, index) => (chosen.has(index) ? drop(scan) : scan));
    }
  }
  return null;
}

/** `write` must throw when the storage is full and leave the previous value in place, as localStorage.setItem does. */
export function storeScans<T extends Stored>(scans: T[], write: (json: string) => void): SaveOutcome {
  let next = scans;
  for (;;) {
    try {
      write(JSON.stringify(next));
      return next === scans ? "saved" : "trimmed";
    } catch {
      const lighter = dropPictures(next);
      if (!lighter) return "failed";
      next = lighter;
    }
  }
}
