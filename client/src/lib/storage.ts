// Small settings kept in this browser. A private window may refuse the storage: the app then works with the defaults.

export function readSetting(key: string) { try { return localStorage.getItem(key); } catch { return null; } }

export function writeSetting(key: string, value: string | null) { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* storage unavailable */ } }

export function readFlag(key: string, fallback: boolean) { const value = readSetting(key); return value === null ? fallback : value === "1"; }

/** A random UUID. crypto.randomUUID exists only on https pages, a clinic's own server may be opened over http. */
export function uid() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}
