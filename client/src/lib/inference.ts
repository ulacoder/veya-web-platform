// Sending a photo to the AI with a fallback: the cloud server first, a retry if it is down or waking up, then the same AI
// running on this laptop (tools/run_local.bat in the veya-ai-model repository). A doctor's work must not stop
// because one server is unreachable.

export const LOCAL_ENDPOINT = "http://127.0.0.1:8000/predict";

export type Via = "cloud" | "local";
export type Prediction<T> = { data: T; via: Via };

export class ServerError extends Error {
  constructor(public status: number) { super(`HTTP ${status}`); }
}

type Options = {
  endpoint: string;
  localEndpoint?: string;
  signal?: AbortSignal;
  retryDelayMs?: number;
  wakeTimeoutMs?: number; // how long to keep asking a server that answers "not ready yet"
  attemptTimeoutMs?: number;
  online?: boolean;
  fetchImpl?: typeof fetch;
};

async function send<T>(url: string, file: File, fetchImpl: typeof fetch, timeoutMs: number, signal?: AbortSignal): Promise<T> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal?.addEventListener("abort", stop, { once: true });
  if (signal?.aborted) controller.abort();
  const timer = setTimeout(stop, timeoutMs);
  try {
    const body = new FormData();
    // The file name often holds the patient's name, so it stays on this device.
    body.append("file", file, `photo.${(file.type.split("/")[1] || "jpg").replace("jpeg", "jpg")}`);
    // On a clinic's own server the AI sits behind the same address and login, which needs this header.
    const ownServer = typeof location !== "undefined" && url.startsWith(`${location.origin}/api/`);
    const response = await fetchImpl(url, { method: "POST", body, signal: controller.signal, ...(ownServer ? { headers: { "X-Veya": "1" } } : {}) });
    if (!response.ok) throw new ServerError(response.status);
    return (await response.json()) as T;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

/** 4xx means the photo itself was refused: another server would refuse it too, so there is no point in retrying. */
const isRefusal = (error: unknown) => error instanceof ServerError && error.status < 500;
/** The hosting answers like this while the AI server is waking up, restarting or finishing another photo. */
const isWaking = (error: unknown) => error instanceof ServerError && [502, 503, 504].includes(error.status);
const isTimeout = (error: unknown) => error instanceof Error && error.name === "AbortError";

export async function requestPrediction<T>(file: File, options: Options): Promise<Prediction<T>> {
  const { endpoint, localEndpoint = LOCAL_ENDPOINT, signal, retryDelayMs = 2000, wakeTimeoutMs = 90_000, attemptTimeoutMs = 110_000 } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  const online = options.online ?? (typeof navigator === "undefined" ? true : navigator.onLine);

  let cloudError: unknown = new TypeError("offline");
  const started = Date.now();
  for (let attempt = 0; online; attempt++) {
    try {
      return { data: await send<T>(endpoint, file, fetchImpl, attemptTimeoutMs, signal), via: "cloud" };
    } catch (error) {
      if (signal?.aborted || isRefusal(error)) throw error;
      cloudError = error;
      if (isTimeout(error)) break; // the server hangs: waiting for it a second time only delays the patient
      if (isWaking(error) ? Date.now() - started > wakeTimeoutMs : attempt >= 1) break;
      await new Promise((resolve) => setTimeout(resolve, isWaking(error) ? retryDelayMs * 2 : retryDelayMs));
      if (signal?.aborted) throw new DOMException("cancelled", "AbortError");
    }
  }

  try {
    return { data: await send<T>(localEndpoint, file, fetchImpl, attemptTimeoutMs, signal), via: "local" };
  } catch (error) {
    if (signal?.aborted || isRefusal(error)) throw error;
    throw cloudError; // no AI on this laptop: report the original problem, not "localhost is closed"
  }
}

/** The free server falls asleep. Asking it early means it is awake by the time the photo is taken. */
export function wakeServer(endpoint: string) {
  try { void fetch(new URL("/health", endpoint), { mode: "no-cors", cache: "no-store" }).catch(() => undefined); } catch { /* a bad address shows up on the first analysis */ }
}
