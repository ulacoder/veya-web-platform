// The clinic's server.

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

/** Worth trying again later: no connection, the server restarts, or too many requests. */
export const isTemporary = (error: unknown) => !(error instanceof ApiError) || error.status >= 500 || error.status === 429 || error.code === "conflict";

export async function api<T = void>(method: string, address: string, body?: unknown): Promise<T> {
  const raw = body instanceof Blob;
  const response = await fetch(`/api${address}`, {
    method, cache: "no-store", signal: AbortSignal.timeout(raw ? 120_000 : 60_000),
    headers: { "X-Veya": "1", ...(body === undefined || raw ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  });
  if (response.status === 204) return undefined as T;
  const data = await response.json().catch(() => null); // a site without the server part answers with its start page
  if (!response.ok) {
    const code = data?.error?.code ?? "server_error";
    if (code === "not_signed_in") window.dispatchEvent(new Event("veya-signed-out"));
    throw new ApiError(response.status, code);
  }
  if (data === null) throw new ApiError(503, "database_off");
  return data as T;
}

export type ServerStatus = { state: "ok" | "off" | "unreachable"; signup: "code" | "open" | "closed"; mail: boolean; realPatients: boolean };

export async function readStatus(): Promise<ServerStatus> {
  try {
    const { database, signup, mail, realPatients } = await api<{ database: string; signup: ServerStatus["signup"]; mail: boolean; realPatients: boolean }>("GET", "/status");
    return { state: database === "ok" ? "ok" : "off", signup, mail, realPatients };
  } catch (error) {
    const missing = error instanceof ApiError && (error.status === 404 || error.code === "database_off");
    return { state: missing ? "off" : "unreachable", signup: "closed", mail: false, realPatients: false };
  }
}
