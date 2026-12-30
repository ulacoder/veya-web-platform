// Small settings kept in this browser. A private window may refuse the storage: the app then works with the defaults.

export function readSetting(key: string) { try { return localStorage.getItem(key); } catch { return null; } }

export function writeSetting(key: string, value: string | null) { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* storage unavailable */ } }

export function readFlag(key: string, fallback: boolean) { const value = readSetting(key); return value === null ? fallback : value === "1"; }

export function uid() { try { return crypto.randomUUID(); } catch { return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`; } }
