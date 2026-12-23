// The clinic database. A screening is always written to this device first and then sent to the server, so a lost
// connection never loses work: whatever has no "syncedAt" yet is sent again when the connection returns.

export type CloudUser = { id: string; email: string; name: string; hospital: string; role: "admin" | "doctor"; mustChangePassword: boolean };
export type CloudState = "ready" | "off" | "unreachable";

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

export async function api<T>(method: string, path: string, body?: unknown, timeoutMs = 25_000): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method, credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(timeoutMs),
    headers: { "X-Veya": "1", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 204) return undefined as T;
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(response.status, (data as { error?: string } | null)?.error || `http_${response.status}`);
  if (data === null) throw new ApiError(502, "bad_answer");
  return data as T;
}

export async function cloudState(): Promise<CloudState> {
  try {
    const health = await api<{ service?: string; database?: string }>("GET", "/health", undefined, 10_000);
    return health.database === "ok" ? "ready" : "off";
  } catch (error) {
    // Only 404 means "no server part here". A gateway error or a Wi-Fi login page must not switch the clinic login off.
    return error instanceof ApiError && error.status === 404 ? "off" : "unreachable";
  }
}

type Syncable = { recordId?: string; source?: string; syncedAt?: string; syncError?: string };
export const isPending = (scan: Syncable) => scan.source === "live" && Boolean(scan.recordId) && !scan.syncedAt;

/** Sends unsent screenings one by one. A refused record is marked and does not block the ones after it. */
export async function sendPending<T extends Syncable>(scans: T[], send: (scan: T) => Promise<unknown>, mark: (recordId: string, change: Pick<Syncable, "syncedAt" | "syncError">) => void): Promise<number> {
  let sent = 0;
  let failure: ApiError | null = null;
  for (const scan of scans.filter(isPending)) {
    try {
      await send(scan);
      mark(scan.recordId!, { syncedAt: new Date().toISOString(), syncError: undefined });
      sent++;
    } catch (error) {
      if (!(error instanceof ApiError) || [401, 403, 429, 502, 503, 504].includes(error.status)) throw error; // no connection or login: try all later
      if (error.status >= 500) { failure = error; continue; } // this one record failed: the patients after it must not wait
      mark(scan.recordId!, { syncError: error.code });
    }
  }
  if (failure) throw failure;
  return sent;
}

/** One list from two places: the full copy on this device wins over the short one from the server. */
export function joinScans<T extends { recordId?: string; syncedAt?: string }>(local: T[], remote: T[] | null): T[] {
  if (!remote) return local;
  const known = new Set(local.map((scan) => scan.recordId));
  const onServer = new Set(remote.map((scan) => scan.recordId));
  // Sent earlier but no longer on the server: deleted on another device.
  return [...local.filter((scan) => !scan.syncedAt || onServer.has(scan.recordId)), ...remote.filter((scan) => !known.has(scan.recordId))];
}

/** The whole history, page by page. */
export async function fetchScreenings<T>(): Promise<T[]> {
  const all: T[] = [];
  let next: string | null = "";
  while (next !== null) {
    const page: { screenings: T[]; next?: string | null } = await api("GET", `/screenings${next ? `?before=${encodeURIComponent(next)}` : ""}`);
    all.push(...page.screenings);
    next = page.next ?? null;
  }
  return all;
}
