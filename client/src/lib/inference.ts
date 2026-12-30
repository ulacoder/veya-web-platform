// Sends one photo to the AI. The free server falls asleep: while it wakes up the hosting either holds the request or
// refuses it for a while, so a refused connection is asked again instead of failing the patient's analysis.

export class ServerError extends Error {
  constructor(public status: number) { super(`HTTP ${status}`); }
}
export class TimeoutError extends Error {}

type Options = {
  signal?: AbortSignal;
  attemptTimeoutMs?: number; // waking up (about a minute) + the analysis itself (about 50 s) + a margin
  wakeWindowMs?: number; // how long to keep asking a server that refuses the connection
  retryDelayMs?: number;
  fetchImpl?: typeof fetch;
  isOnline?: () => boolean;
};

const aborted = () => new DOMException("cancelled", "AbortError");

async function send(url: string, file: File, fetchImpl: typeof fetch, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
  if (signal?.aborted) throw aborted();
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal?.addEventListener("abort", stop, { once: true });
  const started = Date.now();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
  try {
    const body = new FormData();
    // The file name often holds the patient's name and the server writes it to its log, so it stays on this device.
    body.append("file", file, `photo.${(file.type.split("/")[1] || "jpg").replace("jpeg", "jpg")}`);
    const response = await fetchImpl(url, { method: "POST", body, signal: controller.signal });
    if (!response.ok) throw new ServerError(response.status);
    return await response.json();
  } catch (error) {
    if (signal?.aborted) throw aborted();
    if (!timedOut) throw error;
    // A timer that fires far too late means the phone froze the page in the background and the connection is gone.
    if (Date.now() - started > timeoutMs + 5000) throw new TypeError("connection lost in the background");
    throw new TimeoutError("timeout");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

/** Without CORS headers the hosting's own 502 page reaches the browser as a network error (TypeError). */
const mayBeWaking = (error: unknown) => error instanceof TypeError || (error instanceof ServerError && [502, 503, 504].includes(error.status));

export async function requestPrediction(url: string, file: File, options: Options = {}): Promise<unknown> {
  const { signal, attemptTimeoutMs = 180_000, wakeWindowMs = 90_000, retryDelayMs = 4000, fetchImpl = fetch, isOnline = () => navigator.onLine !== false } = options;
  const started = Date.now();
  for (let attempt = 0; ; attempt++) {
    try {
      return await send(url, file, fetchImpl, attemptTimeoutMs, signal);
    } catch (error) {
      if (!mayBeWaking(error)) throw error;
      const wait = isOnline() ? wakeWindowMs : Math.min(wakeWindowMs, 10_000); // no internet: say so soon
      if (attempt >= 1 && Date.now() - started > wait) throw error;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, retryDelayMs);
        signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
      }); // a cancelled analysis stops at once: send() checks the signal first
    }
  }
}

/** Is the AI server there? Any answer except a hosting error counts. Not "/health": ad blockers stop requests to that address. */
export async function serverAnswers(endpoint: string, signal?: AbortSignal, timeoutMs = 90_000): Promise<boolean> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal?.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(stop, timeoutMs); // a sleeping server needs about a minute
  try {
    const response = await fetch(new URL("/model", endpoint), { cache: "no-store", signal: controller.signal });
    return response.status < 500;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}
