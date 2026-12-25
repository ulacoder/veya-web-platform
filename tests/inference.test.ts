import { describe, expect, it, vi } from "vitest";
import { requestPrediction, ServerError, TimeoutError } from "@/lib/inference";
import { uploadSize } from "@/lib/image";

const file = new File(["x"], "Иванов Иван.jpg", { type: "image/jpeg" });
const ok = () => new Response(JSON.stringify({ n: 1 }), { status: 200 });
const ask = (fetchImpl: unknown, extra = {}) => requestPrediction("https://ai/predict", file, { fetchImpl: fetchImpl as typeof fetch, retryDelayMs: 1, isOnline: () => true, ...extra });
const hang = (_url: string, init: RequestInit) => new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(new DOMException("stop", "AbortError"))));

describe("asking the AI server", () => {
  it("waits for a server that is waking up", async () => {
    let asked = 0;
    const f = vi.fn(async () => { asked++; if (asked < 3) throw new TypeError("Failed to fetch"); if (asked < 6) return new Response("", { status: 502 }); return ok(); });
    expect(await ask(f)).toEqual({ n: 1 });
    expect(f).toHaveBeenCalledTimes(6);
  });
  it("gives up when the server stays away", async () => {
    const f = vi.fn(async () => { throw new TypeError("Failed to fetch"); });
    await expect(ask(f, { wakeWindowMs: -1 })).rejects.toBeInstanceOf(TypeError);
    expect(f).toHaveBeenCalledTimes(2);
  });
  it("does not repeat a request the server refused", async () => {
    const f = vi.fn(async () => new Response("", { status: 422 }));
    await expect(ask(f)).rejects.toEqual(new ServerError(422));
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("reports a server that hangs", async () => {
    await expect(ask(vi.fn(hang), { attemptTimeoutMs: 10 })).rejects.toBeInstanceOf(TimeoutError);
  });
  it("asks again after the phone froze the page in the background", async () => {
    const now = vi.spyOn(Date, "now");
    let clock = 0;
    now.mockImplementation(() => clock);
    let asked = 0;
    const f = vi.fn((url: string, init: RequestInit) => { if (++asked > 1) return Promise.resolve(ok()); clock = 600_000; return hang(url, init); });
    expect(await ask(f, { attemptTimeoutMs: 10 })).toEqual({ n: 1 });
    now.mockRestore();
  });
  it("stops at once when cancelled, also between two attempts", async () => {
    const controller = new AbortController();
    const f = vi.fn(async () => { setTimeout(() => controller.abort(), 5); throw new TypeError("Failed to fetch"); });
    await expect(ask(f, { signal: controller.signal, retryDelayMs: 60_000 })).rejects.toMatchObject({ name: "AbortError" });
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("does not send the file name, which may hold the patient's name", async () => {
    let name = "";
    await ask(async (_url: string, init: RequestInit) => { name = ((init.body as FormData).get("file") as File).name; return ok(); });
    expect(name).toBe("photo.jpg");
  });
});

describe("size of the uploaded photo", () => {
  it.each([[4000, 3000, 2048, 1536, true], [3024, 4032, 1536, 2048, true], [1600, 1200, 1600, 1200, false], [2048, 2048, 2048, 2048, false]])("%i×%i → %i×%i", (w, h, width, height, shrink) => {
    expect(uploadSize(w, h)).toEqual({ width, height, shrink });
  });
});
