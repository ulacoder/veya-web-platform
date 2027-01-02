// Looks every minute whether the parts of the server are alive, and tells the person who runs it. The web process does
// this. If that one is down itself, only a look from outside at /api/status notices it.
import { statfs } from "node:fs/promises";
import type pg from "pg";
import { inScope } from "./db.js";

const WORKER_SILENT_MINUTES = 5;
const BACKUP_SILENT_HOURS = 26;
const QUEUE_SLOW_MINUTES = 30;
const FAILED_PER_HOUR = 3;
const DISK_FREE = 0.1;
const REMIND_MS = 86_400_000;

export const PROBLEMS = {
  database: "База данных не отвечает. Скрининги копятся на телефонах врачей и уйдут, когда она вернётся.",
  worker: "Программа, которая отправляет снимки ИИ, остановилась. Проверьте: docker compose ps, docker compose logs worker",
  queue: "Снимки ждут ответа ИИ дольше получаса.",
  failures: "За час ИИ не смог ответить на несколько снимков. Проверьте: docker compose logs ai",
  backup: "Резервной копии нет больше суток. Проверьте: docker compose logs backup",
  disk: "На диске со снимками осталось меньше 10% места.",
};
export type Problem = keyof typeof PROBLEMS;
export type Watched = { pool: pg.Pool; imagesDir: string | null; backups: boolean };

const freeShare = async (folder: string) => { const { bavail, blocks } = await statfs(folder); return bavail / blocks; };

export async function findProblems({ pool, imagesDir, backups }: Watched, free = freeShare): Promise<Problem[]> {
  const found: Problem[] = [];
  try {
    const { silent, queue } = await inScope(pool, {}, async (db) => ({
      silent: Object.fromEntries((await db.query("SELECT name, extract(epoch FROM now() - at)::float / 60 AS minutes FROM heartbeats")).rows.map(({ name, minutes }) => [name, minutes])) as Record<"worker" | "backup", number>,
      queue: (await db.query("SELECT * FROM queue_state()")).rows[0] as { oldest_minutes: number; failed_last_hour: number },
    }));
    if (silent.worker > WORKER_SILENT_MINUTES) found.push("worker");
    if (queue.oldest_minutes > QUEUE_SLOW_MINUTES) found.push("queue");
    if (queue.failed_last_hour >= FAILED_PER_HOUR) found.push("failures");
    if (backups && silent.backup > BACKUP_SILENT_HOURS * 60) found.push("backup");
  } catch { found.push("database"); }
  if (imagesDir && (await free(imagesDir).catch(() => 1)) < DISK_FREE) found.push("disk");
  return found;
}

export const beat = (pool: pg.Pool) => inScope(pool, {}, (db) => db.query("UPDATE heartbeats SET at = now() WHERE name = 'worker'"));

/** Tells about a problem when it appears, once a day while it lasts, and when it is over. */
export function createWatch(look: () => Promise<Problem[]>, tell: (text: string) => Promise<void>, now = Date.now) {
  const told = new Map<Problem, number>();
  const seen = new Set<Problem>();
  return async () => {
    const found = await look();
    // Two looks in a row: a restart of one part takes less than a minute and is not worth a message at night.
    const lasting = found.filter((problem) => seen.has(problem));
    seen.clear();
    found.forEach((problem) => seen.add(problem));
    for (const problem of lasting) {
      if (now() - (told.get(problem) ?? -Infinity) < REMIND_MS) continue;
      told.set(problem, now());
      await tell(PROBLEMS[problem]);
    }
    for (const problem of [...told.keys()]) if (!found.includes(problem)) { told.delete(problem); await tell(`Снова в порядке. Было: ${PROBLEMS[problem]}`); }
  };
}

export type AlertSettings = { site: string; email?: string; telegram?: { token: string; chat: string } };

/** To the log always, and to email and Telegram if they are set. No message holds a clinic's or a patient's data. */
export function createAlarm({ site, email, telegram }: AlertSettings, sendMail: (to: string, subject: string, text: string) => Promise<boolean>) {
  return async (text: string) => {
    console.error(JSON.stringify({ event: "alert", text }));
    const message = `Veya, ${site}\n${text}`;
    if (email) await sendMail(email, "Veya: сервер", message);
    if (telegram) {
      await fetch(`https://api.telegram.org/bot${telegram.token}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: telegram.chat, text: message }), signal: AbortSignal.timeout(15_000) })
        .then((answer) => { if (!answer.ok) throw new Error(`HTTP ${answer.status}`); })
        .catch((error: Error) => console.error(JSON.stringify({ event: "telegram_failed", message: error.message.replaceAll(telegram.token, "…") })));
    }
  };
}
