import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import type pg from "pg";

const FOLDER = new URL("./migrations/", import.meta.url);
/** The newest migration the server code needs. */
export const SCHEMA_VERSION = 6;

export type Migration = { id: number; name: string; sql: string; checksum: string };

export async function readMigrations(folder = FOLDER): Promise<Migration[]> {
  const names = (await readdir(folder)).filter((name) => /^\d{3}_\w+\.sql$/.test(name)).sort();
  return Promise.all(names.map(async (name) => {
    const sql = await readFile(new URL(name, folder), "utf8");
    return { id: Number(name.slice(0, 3)), name, sql, checksum: createHash("sha256").update(sql).digest("hex") };
  }));
}

/** Applies the missing migrations in order, all in one transaction. Runs as the owner of the tables, not as veya_app. */
export async function migrate(pool: pg.Pool, migrations: Migration[], appPassword?: string): Promise<string[]> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(838592)"); // two servers starting together must not migrate twice
    await client.query("CREATE SCHEMA IF NOT EXISTS veya");
    await client.query("SET LOCAL search_path = veya");
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (id int PRIMARY KEY, name text NOT NULL, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())");
    const applied = new Map((await client.query("SELECT id, checksum FROM schema_migrations")).rows.map((row) => [row.id as number, row.checksum as string]));
    const added: string[] = [];
    for (const { id, name, sql, checksum } of migrations) {
      const before = applied.get(id);
      if (before && before !== checksum) throw new Error(`${name} was changed after it had been applied. Add a new migration instead.`);
      if (before) continue;
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (id, name, checksum) VALUES ($1, $2, $3)", [id, name, checksum]);
      added.push(name);
    }
    await client.query("GRANT SELECT ON schema_migrations TO veya_app");
    if (appPassword) {
      const { rows } = await client.query("SELECT format('ALTER ROLE veya_app LOGIN PASSWORD %L', $1::text) AS sql", [appPassword]);
      await client.query(rows[0].sql);
    }
    await client.query("COMMIT");
    return added;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
