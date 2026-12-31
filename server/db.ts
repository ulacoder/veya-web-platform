import pg from "pg";

export type Db = Pick<pg.ClientBase, "query">;
/** Whose rows a transaction may see. PostgreSQL enforces it, see the policies in server/migrations. */
export type Scope = { clinicId?: string; userId?: string };

export function createPool(connectionString: string, size = 10): pg.Pool {
  const pool = new pg.Pool({ connectionString, max: size, connectionTimeoutMillis: 8_000, idleTimeoutMillis: 10_000 });
  pool.on("error", (error) => console.error(`database connection lost: ${error.message}`)); // without this it would stop the server
  return pool;
}

/** Runs all steps in one transaction that sees only the rows of the given clinic and person. */
export async function inScope<T>(pool: pg.Pool, scope: Scope, work: (db: Db) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('search_path', 'veya', true), set_config('veya.clinic_id', $1, true), set_config('veya.user_id', $2, true)", [scope.clinicId ?? "", scope.userId ?? ""]);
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

/** Row security does not apply to a superuser or to the owner of the tables, so the server must not run as one of them. */
export async function rowSecurityWorks(pool: pg.Pool): Promise<boolean> {
  return (await pool.query("SELECT bool_and(row_security_active(oid)) AS active FROM pg_class WHERE relnamespace = 'veya'::regnamespace AND relname IN ('patients', 'screenings', 'users')")).rows[0].active === true;
}
