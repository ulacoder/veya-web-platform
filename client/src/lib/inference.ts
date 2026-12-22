// Sending a photo to the AI with a fallback: the cloud server first, one retry if it is down, then the same AI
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
    body.append("file", file);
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
const isTimeout = (error: unknown) => error instanceof Error && error.name === "AbortError";

export async function requestPrediction<T>(file: File, options: Options): Promise<Prediction<T>> {
  const { endpoint, localEndpoint = LOCAL_ENDPOINT, signal, retryDelayMs = 2000, attemptTimeoutMs = 110_000 } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  const online = options.online ?? (typeof navigator === "undefined" ? true : navigator.onLine);

  let cloudError: unknown = new TypeError("offline");
  for (let attempt = 0; online && attempt < 2; attempt++) {
    try {
      return { data: await send<T>(endpoint, file, fetchImpl, attemptTimeoutMs, signal), via: "cloud" };
    } catch (error) {
      if (signal?.aborted || isRefusal(error)) throw error;
      cloudError = error;
      if (isTimeout(error)) break; // the server hangs: waiting for it a second time only delays the patient
      if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    }
  }

  try {
    return { data: await send<T>(localEndpoint, file, fetchImpl, attemptTimeoutMs, signal), via: "local" };
  } catch (error) {
    if (signal?.aborted || isRefusal(error)) throw error;
    throw cloudError; // no AI on this laptop: report the original problem, not "localhost is closed"
  }
}
