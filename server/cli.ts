// Commands for the person who runs the server. They connect as the owner of the tables (OWNER_DATABASE_URL).
//   migrate              applies new migrations and sets the password of the server's own database role
//   reset-link <email>   a one-time password link for anyone, also for a clinic's owner
import { createPool } from "./db.js";
import { migrate, readMigrations } from "./migrate.js";
import { newToken, sha256 } from "./secrets.js";

const [command, argument] = process.argv.slice(2);
const { OWNER_DATABASE_URL, APP_DB_PASSWORD, SITE_URL = "http://localhost:3000" } = process.env;
if (!OWNER_DATABASE_URL) throw new Error("Set OWNER_DATABASE_URL.");
const pool = createPool(OWNER_DATABASE_URL, 1);

try {
  if (command === "migrate") {
    const added = await migrate(pool, await readMigrations(), APP_DB_PASSWORD);
    console.log(added.length ? `Applied: ${added.join(", ")}` : "The database is up to date.");
  } else if (command === "reset-link" && argument) {
    const token = newToken();
    const { rowCount } = await pool.query(
      `INSERT INTO veya.password_resets (token_hash, user_id, clinic_id, expires_at)
       SELECT $1, u.id, m.clinic_id, now() + interval '1 day' FROM veya.users u JOIN veya.memberships m ON m.user_id = u.id
       WHERE u.email = lower($2) AND m.active ORDER BY m.created_at LIMIT 1`, [sha256(token), argument]);
    console.log(rowCount ? `Works once, for 24 hours:\n${SITE_URL}/reset#${token}` : "There is no such account.");
    if (!rowCount) process.exitCode = 1;
  } else {
    console.error("Commands: migrate, reset-link <email>");
    process.exitCode = 1;
  }
} finally {
  await pool.end();
}
