import pg from "pg";
import { MIGRATIONS } from "./schema.js";

export type Queryable = Pick<pg.Pool, "query">;

export function createPool(connectionString: string): pg.Pool {
  const pool = new pg.Pool({ connectionString, max: process.env.VERCEL ? 2 : 10, connectionTimeoutMillis: 8_000, idleTimeoutMillis: 10_000 });
  pool.on("error", (error) => console.error("database connection lost:", error.message)); // without this a dropped idle connection stops the server
  return pool;
}

/** Runs all steps in one transaction: either everything is saved or nothing is. */
export async function transaction<T>(pool: pg.Pool, work: (db: Queryable) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function migrate(pool: pg.Pool): Promise<void> {
  await transaction(pool, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(838592)"); // two servers starting together must not migrate twice
    await db.query("CREATE SCHEMA IF NOT EXISTS veya");
    await db.query("CREATE TABLE IF NOT EXISTS veya.migrations (id int PRIMARY KEY, at timestamptz NOT NULL DEFAULT now())");
    const done = new Set((await db.query("SELECT id FROM veya.migrations")).rows.map((row) => row.id as number));
    for (const step of MIGRATIONS) {
      if (done.has(step.id)) continue;
      await db.query(step.sql);
      await db.query("INSERT INTO veya.migrations (id) VALUES ($1)", [step.id]);
    }
  });
}
