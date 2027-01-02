import { describe, expect, it } from "vitest";
import { storeScans } from "@/lib/history";

/** Behaves like localStorage: a value over the quota throws and the previous one stays. */
function storage(quota: number) {
  const box = { value: "[]", write: (json: string) => { if (json.length > quota) throw new DOMException("full", "QuotaExceededError"); box.value = json; } };
  return box;
}
const scan = (n: number, size = 500) => ({ recordId: `r${n}`, image: "i".repeat(size), explanation: { summary: "", findings: [], heatmap: "h".repeat(size) } });
const many = (n: number) => Array.from({ length: n }, (_, i) => scan(i));

describe("history in a full browser storage", () => {
  it("keeps every patient and gives up old pictures first", () => {
    const box = storage(60_000);
    expect(storeScans(many(60), box.write)).toBe("trimmed");
    const kept = JSON.parse(box.value);
    expect(kept).toHaveLength(60);
    expect(kept[0].image).toBeDefined();
    expect(kept[59].explanation.heatmap).toBeUndefined();
  });
  it("does not cut the history at 100 screenings", () => {
    const box = storage(1e9);
    expect(storeScans(many(150), box.write)).toBe("saved");
    expect(JSON.parse(box.value)).toHaveLength(150);
  });
  it("says so when a screening cannot be saved, and leaves the saved ones as they were", () => {
    const box = storage(3000);
    storeScans([scan(1)], box.write);
    const before = box.value;
    expect(storeScans(many(100), box.write)).toBe("failed");
    expect(box.value).toBe(before);
  });
});
