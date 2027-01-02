// The second step of the sign-in: six digits from an authenticator app (RFC 6238), or a spare code for a lost phone.
import { createHmac, randomBytes } from "node:crypto";
import type pg from "pg";
import { inScope } from "./db.js";
import { sameText, sha256 } from "./secrets.js";
import type { Vault } from "./vault.js";

const STEP_MS = 30_000;
const SPARE_CODES = 8;
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; // base32

export function base32(data: Buffer): string {
  let bits = "";
  for (const byte of data) bits += byte.toString(2).padStart(8, "0");
  return (bits.match(/.{1,5}/g) ?? []).map((part) => LETTERS[parseInt(part.padEnd(5, "0"), 2)]).join("");
}

export function codeAt(secret: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", secret).update(counter).digest();
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** A phone's clock may be half a minute off. */
function stepOf(secret: Buffer, code: string): number | undefined {
  const now = Math.floor(Date.now() / STEP_MS);
  return [now, now - 1, now + 1].find((step) => sameText(codeAt(secret, step), code));
}

const plain = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");
const place = (userId: string) => `code/${userId}`;

export function createCodes(pool: pg.Pool, vault: Vault | null) {
  /** True once for every code: a code that was seen over the shoulder is already used. */
  const use = async (userId: string, sealed: Buffer, given: string): Promise<boolean> => {
    const code = plain(given);
    if (!/^\d{6}$/.test(code)) return inScope(pool, { userId }, async (db) => Boolean((await db.query("DELETE FROM recovery_codes WHERE user_id = $1 AND code_hash = $2", [userId, sha256(code)])).rowCount));
    if (!vault) throw new Error("DATA_KEY is missing, so the codes cannot be checked");
    const step = stepOf(vault.open(sealed, place(userId)), code);
    return step !== undefined && inScope(pool, { userId }, async (db) => Boolean((await db.query("UPDATE users SET totp_step = $2 WHERE id = $1 AND totp_step < $2", [userId, step])).rowCount));
  };
  return {
    available: Boolean(vault),
    use,
    /** A new secret waits until the person proves with a first code that the phone has it. */
    async prepare(userId: string): Promise<string> {
      const secret = randomBytes(20);
      await inScope(pool, { userId }, (db) => db.query("UPDATE users SET totp_secret = $2 WHERE id = $1 AND NOT totp_on", [userId, vault!.seal(secret, place(userId))]));
      return base32(secret);
    },
    /** Switches the codes on and returns the spare ones. They are shown once. */
    async turnOn(userId: string): Promise<string[]> {
      const spare = Array.from({ length: SPARE_CODES }, () => base32(randomBytes(8)).slice(0, 12).replace(/(.{4})(?=.)/g, "$1-"));
      await inScope(pool, { userId }, async (db) => {
        await db.query("UPDATE users SET totp_on = true WHERE id = $1", [userId]);
        await db.query("DELETE FROM recovery_codes WHERE user_id = $1", [userId]);
        await db.query("INSERT INTO recovery_codes (user_id, code_hash) SELECT $1, unnest($2::text[])", [userId, spare.map((code) => sha256(plain(code)))]);
      });
      return spare;
    },
    async turnOff(userId: string): Promise<void> {
      await inScope(pool, { userId }, async (db) => {
        await db.query("UPDATE users SET totp_on = false, totp_secret = NULL WHERE id = $1", [userId]);
        await db.query("DELETE FROM recovery_codes WHERE user_id = $1", [userId]);
      });
    },
  };
}
export type Codes = ReturnType<typeof createCodes>;
