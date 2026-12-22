// Backup of the scan history. The history lives in this browser, so clearing the browser or losing the laptop
// would lose it. A backup is one JSON file that restores everything, including explanations and previews.

export type BackupScan = { recordId?: string; id: string; name: string; scannedAt?: string; date?: string; time?: string };

const FORMAT = "veya-history";
const VERSION = 1;

export function makeBackup<T extends BackupScan>(scans: T[], now = new Date()): string {
  return JSON.stringify({ format: FORMAT, version: VERSION, createdAt: now.toISOString(), scans });
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Reads a backup file. Throws when the file is not a VEYA backup, so a wrong file can never damage the history. */
export function parseBackup<T extends BackupScan>(text: string): T[] {
  const value: unknown = JSON.parse(text);
  if (!isObject(value) || value.format !== FORMAT || value.version !== VERSION || !Array.isArray(value.scans)) throw new Error("notBackup");
  const valid = value.scans.every((scan) => isObject(scan) && typeof scan.id === "string" && typeof scan.name === "string");
  if (!valid) throw new Error("notBackup");
  return value.scans as T[];
}

/** Adds scans from a backup. A scan that is already here is kept as it is; the newest come first. */
export function mergeScans<T extends BackupScan>(current: T[], restored: T[], keyOf: (scan: T) => string): { scans: T[]; added: number } {
  const known = new Set(current.map(keyOf));
  const fresh = restored.filter((scan) => { const key = keyOf(scan); if (known.has(key)) return false; known.add(key); return true; });
  const time = (scan: T) => Date.parse(scan.scannedAt || "") || 0;
  return { scans: [...current, ...fresh].sort((a, b) => time(b) - time(a)), added: fresh.length };
}
