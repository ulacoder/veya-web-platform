import { describe, expect, it, vi } from "vitest";
import { requestPrediction, ServerError } from "@/lib/inference";

const file = new File(["x"], "eye.jpg", { type: "image/jpeg" });
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const base = { endpoint: "https://cloud/predict", localEndpoint: "http://local/predict", retryDelayMs: 0, wakeTimeoutMs: -1, online: true };
const run = (fetchImpl: any, extra = {}) => requestPrediction<{ n: number }>(file, { ...base, fetchImpl, ...extra });

describe("requestPrediction", () => {
  it("uses the cloud when it works", async () => {
    const f = vi.fn(async () => ok({ n: 1 }));
    expect(await run(f)).toEqual({ data: { n: 1 }, via: "cloud" });
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("retries once after a short failure", async () => {
    const f = vi.fn().mockRejectedValueOnce(new TypeError("net")).mockResolvedValueOnce(ok({ n: 2 }));
    expect((await run(f)).via).toBe("cloud");
  });
  it("switches to the laptop when the cloud is down", async () => {
    const f = vi.fn(async (url: string) => { if (url.startsWith("https://cloud")) return new Response("", { status: 503 }); return ok({ n: 3 }); });
    expect(await run(f)).toEqual({ data: { n: 3 }, via: "local" });
    expect(f).toHaveBeenCalledTimes(2);
  });
  it("waits for a server that is waking up instead of failing", async () => {
    let asked = 0;
    const f = vi.fn(async () => (++asked < 6 ? new Response("", { status: 502 }) : ok({ n: 6 })));
    expect(await run(f, { wakeTimeoutMs: 5000 })).toEqual({ data: { n: 6 }, via: "cloud" });
  });
  it("never sends the file name, which may hold the patient's name", async () => {
    let sent = "";
    const f = vi.fn(async (_url: string, init: RequestInit) => { sent = ((init.body as FormData).get("file") as File).name; return ok({}); });
    await requestPrediction(new File(["x"], "Иванов Иван.jpg", { type: "image/jpeg" }), { ...base, fetchImpl: f as unknown as typeof fetch });
    expect(sent).toBe("photo.jpg");
  });
  it("goes straight to the laptop without internet", async () => {
    const f = vi.fn(async () => ok({ n: 4 }));
    expect((await run(f, { online: false })).via).toBe("local");
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("does not retry a refused photo", async () => {
    const f = vi.fn(async () => new Response("", { status: 422 }));
    await expect(run(f)).rejects.toMatchObject({ status: 422 });
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("switches when the cloud hangs", async () => {
    const f = vi.fn((url: string, init: RequestInit) => url.startsWith("http://local") ? Promise.resolve(ok({ n: 5 })) :
      new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(new DOMException("stop", "AbortError")))));
    expect((await run(f, { attemptTimeoutMs: 20 })).via).toBe("local");
  });
  it("reports the cloud error when there is no AI anywhere", async () => {
    const f = vi.fn(async (url: string) => { if (url.startsWith("https://cloud")) return new Response("", { status: 502 }); throw new TypeError("refused"); });
    await expect(run(f)).rejects.toBeInstanceOf(ServerError);
  });
  it("stops when the user leaves the page", async () => {
    const c = new AbortController(); c.abort();
    const f = vi.fn(async () => { throw new DOMException("stop", "AbortError"); });
    await expect(run(f, { signal: c.signal })).rejects.toThrow();
    expect(f).toHaveBeenCalledTimes(1);
  });
});
