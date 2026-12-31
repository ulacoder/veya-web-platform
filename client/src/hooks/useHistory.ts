import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";
import { diseaseStatus } from "@/lib/clinical";
import { fromServer, type ServerScreening } from "@/lib/clinicScans";
import { useI18n } from "@/lib/i18n";
import { readWaiting, type Waiting } from "@/lib/outbox";
import { profileInitials } from "@/lib/profiles";
import { demoPatients, readSavedScans, type Patient } from "@/lib/scans";
import { useSession } from "@/lib/session";

export type HistoryQuery = { q: string; risk: "all" | "high" | "normal" };
type Counts = { all: number; high: number; normal: number };
export type History = { items: Patient[]; counts: Counts; failed: boolean; more: (() => void) | null; all: () => Promise<Patient[]> };
export type Stats = { todayCount: number; yesterdayCount: number; highRisk: number; averageMs: number | null; total: number; dr: number; glaucoma: number; cataract: number };

const EVERYTHING: HistoryQuery = { q: "", risk: "all" };
const NO_COUNTS: Counts = { all: 0, high: 0, normal: 0 };
const REFRESH_MS = 5_000;

/** Counts the changes of the history, so that everything shown from it is read again. */
function useVersion() {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const changed = () => setVersion((now) => now + 1);
    const events = ["veya-history-updated", "storage", "online"];
    events.forEach((name) => window.addEventListener(name, changed));
    return () => events.forEach((name) => window.removeEventListener(name, changed));
  }, []);
  return [version, () => setVersion((now) => now + 1)] as const;
}

/** The history of the demo: everything is in this browser. */
function useLocalScans(enabled: boolean, owner: string, showDemo: boolean, version: number): Patient[] {
  const [examples] = useState(demoPatients);
  return useMemo(() => {
    const when = (scan: Patient) => Date.parse(scan.scannedAt || "") || 0;
    return enabled ? [...readSavedScans(owner), ...(showDemo ? examples : [])].sort((a, b) => when(b) - when(a)) : [];
  }, [enabled, owner, showDemo, examples, version]);
}

const notSent = ({ id, body, photos, refused }: Waiting): Patient => ({
  recordId: id, source: "live", status: refused ? "refused" : "waiting", problem: refused, mine: true, patientId: body.patient.id, name: body.patient.name, id: body.patient.number ?? "", initials: profileInitials(body.patient.name),
  date: "", time: "", scannedAt: body.takenAt, eye: body.eye, age: body.age === undefined ? undefined : String(body.age), notes: body.notes, image: photos[0]?.preview, risk: "Normal", score: "", thumb: "fundus-coral",
});

type Page = { items: ServerScreening[]; counts: Counts; next: string | null };

export function useHistory(query: HistoryQuery = EVERYTHING, showDemo = false): History {
  const { session } = useSession();
  const { t } = useI18n();
  const clinic = session.mode === "clinic";
  const [version, refresh] = useVersion();
  const local = useLocalScans(!clinic, session.id, showDemo, version);
  const [server, setServer] = useState<{ items: Patient[]; counts: Counts; next: string | null; failed: boolean }>({ items: [], counts: NO_COUNTS, next: null, failed: false });
  const { q, risk } = query;

  const read = useCallback((before?: string | null) => api<Page>("GET", `/screenings?${new URLSearchParams({ q, risk, ...(before ? { before } : {}) })}`), [q, risk]);
  useEffect(() => {
    if (session.mode !== "clinic") return;
    let alive = true;
    const timer = setTimeout(() => {
      void (async () => {
        const waiting = q || risk !== "all" ? [] : (await readWaiting(session)).map(notSent).reverse();
        const page = await read().catch(() => null);
        if (!alive) return;
        const sent = new Set(page?.items.map(({ id }) => id));
        const own = waiting.filter(({ recordId }) => !sent.has(recordId!));
        setServer((now) => page ? { items: [...own, ...page.items.map(fromServer)], counts: page.counts, next: page.next, failed: false } : { ...now, items: [...own, ...now.items.filter(({ status }) => status !== "waiting" && status !== "refused")], failed: true });
      })();
    }, q ? 250 : 0); // not a request for every letter
    return () => { alive = false; clearTimeout(timer); };
  }, [session, q, risk, read, version]);
  // An analysis that runs on the server changes its row without anything happening on this page.
  const unfinished = clinic && server.items.some(({ status }) => status === "queued" || status === "waiting");
  useEffect(() => { if (!unfinished) return; const timer = setInterval(refresh, REFRESH_MS); return () => clearInterval(timer); }, [unfinished]);

  if (clinic) {
    const { next } = server;
    return {
      ...server,
      more: next ? () => void read(next).then((page) => setServer((now) => ({ ...now, items: [...now.items, ...page.items.map(fromServer)], next: page.next })), () => undefined) : null,
      all: async () => {
        const rows: Patient[] = [];
        for (let page = await read(); ; page = await read(page.next)) { rows.push(...page.items.map(fromServer)); if (!page.next) return rows; }
      },
    };
  }
  const items = local.filter((scan) => (risk === "all" || (scan.risk === "High risk") === (risk === "high")) && `${scan.name || t("unnamedPatient")} ${scan.id}`.toLowerCase().includes(q.trim().toLowerCase()));
  const high = local.filter((scan) => scan.risk === "High risk").length;
  return { items, counts: { all: local.length, high, normal: local.length - high }, failed: false, more: null, all: async () => items };
}

function countScans(scans: Patient[]): Stats {
  const day = (shift: number) => { const date = new Date(); date.setDate(date.getDate() - shift); return scans.filter((scan) => scan.scannedAt && new Date(scan.scannedAt).toDateString() === date.toDateString()).length; };
  const times = scans.filter((scan) => scan.latencyMs).slice(0, 30).map((scan) => scan.latencyMs as number);
  const withResult = scans.filter((scan) => scan.result);
  const found = (key: "dr" | "glaucoma" | "cataract") => withResult.filter((scan) => diseaseStatus(scan.result, key) === "positive").length;
  return {
    todayCount: day(0), yesterdayCount: day(1), highRisk: scans.filter((scan) => scan.risk === "High risk").length, averageMs: times.length ? times.reduce((sum, ms) => sum + ms, 0) / times.length : null,
    total: withResult.length, dr: found("dr"), glaucoma: found("glaucoma"), cataract: found("cataract"),
  };
}

export function useStats(showDemo: boolean): Stats {
  const { session } = useSession();
  const clinic = session.mode === "clinic";
  const [version] = useVersion();
  const local = useLocalScans(!clinic, session.id, showDemo, version);
  const [server, setServer] = useState<Stats>(() => countScans([]));
  useEffect(() => {
    if (!clinic) return;
    let alive = true;
    void api<Stats>("GET", "/stats").then((stats) => { if (alive) setServer(stats); }, () => undefined);
    return () => { alive = false; };
  }, [clinic, version]);
  return useMemo(() => (clinic ? server : countScans(local)), [clinic, server, local]);
}
