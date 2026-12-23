import { describe, expect, it } from "vitest";
import { ApiError, isPending, joinScans, sendPending } from "@/lib/cloud";

type Scan = { recordId: string; source: string; syncedAt?: string; syncError?: string; full?: boolean };
const scan = (recordId: string, over: Partial<Scan> = {}): Scan => ({ recordId, source: "live", ...over });

describe("sending screenings to the database", () => {
  it("sends only what is not saved yet and never demo patients", async () => {
    const sent: string[] = [];
    const scans = [scan("a"), scan("b", { syncedAt: "x" }), scan("c", { source: "demo" })];
    expect(await sendPending(scans, async (s) => { sent.push(s.recordId); }, (id, change) => Object.assign(scans.find((s) => s.recordId === id)!, change))).toBe(1);
    expect(sent).toEqual(["a"]);
    expect(scans.some(isPending)).toBe(false);
  });
  it("keeps everything when the connection is lost", async () => {
    const scans = [scan("a"), scan("b")];
    await expect(sendPending(scans, async () => { throw new TypeError("offline"); }, () => { throw new Error("must not mark"); })).rejects.toThrow("offline");
    expect(scans.every(isPending)).toBe(true);
  });
  it("a record the server cannot store does not hold up the next patients", async () => {
    const sent: string[] = [];
    const marks: string[] = [];
    await expect(sendPending([scan("broken"), scan("next")], async (s) => { if (s.recordId === "broken") throw new ApiError(500, "server_error"); sent.push(s.recordId); }, (id) => { marks.push(id); })).rejects.toThrow("server_error");
    expect(sent).toEqual(["next"]);
    expect(marks).toEqual(["next"]);
  });
  it("one refused record does not block the others", async () => {
    const marks: Record<string, unknown> = {};
    await sendPending([scan("bad"), scan("good")], async (s) => { if (s.recordId === "bad") throw new ApiError(400, "invalid_input"); }, (id, change) => { marks[id] = change; });
    expect(marks.bad).toEqual({ syncError: "invalid_input" });
    expect(marks.good).toHaveProperty("syncedAt");
  });
});

it("joins the device copy and the database without duplicates", () => {
  const local = [scan("new"), scan("both", { syncedAt: "x", full: true }), scan("deleted-elsewhere", { syncedAt: "x" })];
  const joined = joinScans(local, [scan("both", { syncedAt: "x" }), scan("other", { syncedAt: "x" })]);
  expect(joined.map((s) => s.recordId)).toEqual(["new", "both", "other"]);
  expect(joined[1].full).toBe(true);
  expect(joinScans(local, null)).toBe(local);
});
