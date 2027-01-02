import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inScope, rowSecurityWorks } from "../../server/db";
import { migrate, readMigrations, SCHEMA_VERSION } from "../../server/migrate";
import { ADMIN_URL, freshDatabase } from "./setup";

type Database = Awaited<ReturnType<typeof freshDatabase>>;

describe.skipIf(!ADMIN_URL)("migrations", () => {
  const used: Database[] = [];
  const fresh = async () => { const database = await freshDatabase(); used.push(database); return database; };
  afterAll(async () => { for (const database of used) await database.drop(); });

  it("build an empty database once, also when two servers start together", async () => {
    const { owner } = await fresh();
    const all = await readMigrations();
    const [a, b] = await Promise.all([migrate(owner, all), migrate(owner, all)]);
    expect([...a, ...b]).toEqual(all.map(({ name }) => name));
    expect(await migrate(owner, all)).toEqual([]);
    expect(all.at(-1)!.id).toBe(SCHEMA_VERSION);
  });

  it("bring a database of the previous version up to date and keep its data", async () => {
    const { owner } = await fresh();
    const all = await readMigrations();
    await migrate(owner, all.slice(0, 3));
    const [clinic, user, patient, screening] = Array.from({ length: 4 }, () => randomUUID());
    await owner.query("SET search_path = veya");
    await owner.query(`
      INSERT INTO veya.clinics (id, name) VALUES ('${clinic}', 'Old clinic');
      INSERT INTO veya.users (id, email, name, password_hash) VALUES ('${user}', 'old@a.kz', 'Old', 'x');
      INSERT INTO veya.memberships (clinic_id, user_id, role) VALUES ('${clinic}', '${user}', 'owner');
      INSERT INTO veya.patients (clinic_id, id, number, name) VALUES ('${clinic}', '${patient}', 'VE-1', 'P');
      INSERT INTO veya.screenings (clinic_id, id, patient_id, created_by, source, eye, language, photo_count, taken_at) VALUES ('${clinic}', '${screening}', '${patient}', '${user}', 'app', 'OD', 'ru', 1, now());
      INSERT INTO veya.ai_results (clinic_id, screening_id, position, model, model_version, thresholds, raw, duration_ms) VALUES ('${clinic}', '${screening}', 0, 'm', 'v', '{}', '{}', 1);`);
    expect(await migrate(owner, all)).toEqual(["004_plans_and_usage.sql", "005_blind_review.sql", "006_protection.sql"]);
    expect((await owner.query("SELECT s.plan_id, u.analyses, c.name FROM veya.clinics c JOIN veya.subscriptions s ON s.clinic_id = c.id JOIN veya.usage_monthly u ON u.clinic_id = c.id")).rows).toEqual([{ plan_id: "pilot", analyses: 1, name: "Old clinic" }]);
  });

  it("leave nothing behind when one of them fails", async () => {
    const { owner } = await fresh();
    const all = await readMigrations();
    await expect(migrate(owner, [...all, { id: 7, name: "007_broken.sql", sql: "CREATE TABLE half (id int); SELECT broken", checksum: "x" }])).rejects.toThrow();
    expect((await owner.query("SELECT to_regnamespace('veya') AS schema")).rows[0].schema).toBeNull();
  });

  it("refuse a migration that was edited after it had been applied", async () => {
    const { owner } = await fresh();
    const all = await readMigrations();
    await migrate(owner, all);
    await expect(migrate(owner, [{ ...all[0], checksum: "edited" }, ...all.slice(1)])).rejects.toThrow("was changed after it had been applied");
  });
});

// What stays when the server's own checks are forgotten: here SQL runs directly as the server's database role.
describe.skipIf(!ADMIN_URL)("row level security", () => {
  let database: Database;
  let app: pg.Pool;
  const clinics = [randomUUID(), randomUUID()];
  const users = [randomUUID(), randomUUID()];
  const patients = [randomUUID(), randomUUID()];
  const screenings = [randomUUID(), randomUUID()];
  const TABLES = ["clinics", "memberships", "invites", "password_resets", "audit_log", "devices", "patients", "screenings", "screening_images", "ai_results", "doctor_reviews", "consents", "analysis_jobs", "subscriptions", "usage_monthly"];
  const asFirst = <T>(work: (db: Pick<pg.ClientBase, "query">) => Promise<T>) => inScope(app, { clinicId: clinics[0], userId: users[0] }, work);

  beforeAll(async () => {
    database = await freshDatabase();
    await database.build();
    app = database.asApp();
    for (const i of [0, 1]) {
      const [c, u, p, s] = [clinics[i], users[i], patients[i], screenings[i]];
      await database.owner.query(`
        INSERT INTO veya.clinics (id, name) VALUES ('${c}', 'Clinic ${i}');
        INSERT INTO veya.users (id, email, name, password_hash) VALUES ('${u}', '${i}@a.kz', 'Person ${i}', 'secret');
        INSERT INTO veya.memberships (clinic_id, user_id, role) VALUES ('${c}', '${u}', 'owner');
        INSERT INTO veya.sessions (token_hash, user_id, clinic_id, expires_at) VALUES ('${i}', '${u}', '${c}', now() + interval '1 day');
        INSERT INTO veya.invites (clinic_id, id, email, role, token_hash, created_by, expires_at) VALUES ('${c}', '${randomUUID()}', 'x@a.kz', 'doctor', 'i${i}', '${u}', now() + interval '1 day');
        INSERT INTO veya.password_resets (token_hash, user_id, clinic_id, expires_at) VALUES ('r${i}', '${u}', '${c}', now() + interval '1 day');
        INSERT INTO veya.audit_log (clinic_id, user_id, action) VALUES ('${c}', '${u}', 'login');
        INSERT INTO veya.devices (clinic_id, id, phone, lens, adapter_version) VALUES ('${c}', '${randomUUID()}', 'p', 'l', 'v41');
        INSERT INTO veya.patients (clinic_id, id, number, name) VALUES ('${c}', '${p}', 'VE-1', 'Patient ${i}');
        INSERT INTO veya.screenings (clinic_id, id, patient_id, created_by, source, eye, language, photo_count, taken_at) VALUES ('${c}', '${s}', '${p}', '${u}', 'app', 'OD', 'ru', 1, now());
        INSERT INTO veya.screening_images (clinic_id, id, screening_id, kind, position, content_type, bytes, sha256) VALUES ('${c}', '${randomUUID()}', '${s}', 'photo', 0, 'image/jpeg', 1, 'x');
        INSERT INTO veya.ai_results (clinic_id, screening_id, position, model, model_version, thresholds, raw, duration_ms) VALUES ('${c}', '${s}', 0, 'm', 'v', '{}', '{}', 1);
        INSERT INTO veya.doctor_reviews (clinic_id, id, screening_id, reviewer_id, reviewer_role, basis, photo_ok, dr, glaucoma, cataract) VALUES ('${c}', '${randomUUID()}', '${s}', '${u}', 'owner', 'exam', true, 'no', 'no', 'no');
        INSERT INTO veya.consents (clinic_id, screening_id, patient_id, recorded_by, text_version, given_at) VALUES ('${c}', '${s}', '${p}', '${u}', 'v', now());
        INSERT INTO veya.analysis_jobs (clinic_id, screening_id) VALUES ('${c}', '${s}');
        INSERT INTO veya.subscriptions (clinic_id) VALUES ('${c}');
        INSERT INTO veya.usage_monthly (clinic_id, month, analyses) VALUES ('${c}', '2026-12-01', 1);`);
    }
  });
  afterAll(() => database.drop());

  it("is on for the server and off for the owner, and the server can tell the difference", async () => {
    expect(await rowSecurityWorks(app)).toBe(true);
    expect(await rowSecurityWorks(database.owner)).toBe(false);
  });

  it("covers every table that belongs to a clinic", async () => {
    const { rows } = await database.owner.query("SELECT relname FROM pg_class WHERE relnamespace = 'veya'::regnamespace AND relkind = 'r' AND NOT relrowsecurity ORDER BY 1");
    expect(rows.map((row) => row.relname)).toEqual(["heartbeats", "login_attempts", "plans", "schema_migrations"]); // nothing of a clinic in these
  });

  it.each(TABLES)("%s: a clinic reads its own rows only, and without a clinic there are none", async (table) => {
    const key = table === "clinics" ? "id" : "clinic_id";
    const seen = await asFirst((db) => db.query(`SELECT ${key} AS clinic FROM ${table}`));
    expect(seen.rows).toEqual([{ clinic: clinics[0] }]);
    expect((await inScope(app, {}, (db) => db.query(`SELECT 1 FROM ${table}`))).rowCount).toBe(0);
  });

  it("people and sessions of another clinic are invisible, password hashes are invisible to everyone", async () => {
    expect((await asFirst((db) => db.query("SELECT id FROM users"))).rows).toEqual([{ id: users[0] }]);
    expect((await asFirst((db) => db.query("SELECT user_id FROM sessions"))).rows).toEqual([{ user_id: users[0] }]);
    await expect(asFirst((db) => db.query("SELECT password_hash FROM users"))).rejects.toThrow("permission denied");
  });

  it("another clinic's rows cannot be changed or deleted", async () => {
    for (const sql of ["UPDATE screenings SET notes = 'x'", "UPDATE screenings SET deleted_at = now()", "UPDATE patients SET deleted_at = now()", "DELETE FROM screenings", "DELETE FROM patients"]) {
      const changed = await asFirst((db) => db.query(`${sql} WHERE clinic_id = '${clinics[1]}'`)).catch((error: Error) => { expect(error.message).toContain("permission denied"); return { rowCount: 0 }; });
      expect(changed.rowCount, sql).toBe(0);
    }
    expect((await asFirst((db) => db.query("UPDATE users SET name = 'x' WHERE id = $1", [users[1]]))).rowCount).toBe(0);
    expect((await asFirst((db) => db.query("UPDATE clinics SET name = 'x' WHERE id = $1", [clinics[1]]))).rowCount).toBe(0);
    expect((await database.owner.query("SELECT deleted_at FROM veya.screenings WHERE id = $1", [screenings[1]])).rows).toEqual([{ deleted_at: null }]);
  });

  it("nothing can be written into another clinic, and no row can refer to one", async () => {
    await expect(asFirst((db) => db.query("INSERT INTO patients (clinic_id, id, number, name) VALUES ($1, $2, 'VE-9', 'x')", [clinics[1], randomUUID()]))).rejects.toThrow("row-level security");
    await expect(asFirst((db) => db.query("INSERT INTO memberships (clinic_id, user_id, role) VALUES ($1, $2, 'admin')", [clinics[1], users[0]]))).rejects.toThrow("row-level security");
    await expect(asFirst((db) => db.query("INSERT INTO screenings (clinic_id, id, patient_id, created_by, source, eye, language, photo_count, taken_at) VALUES ($1, $2, $3, $4, 'app', 'OD', 'ru', 1, now())", [clinics[0], randomUUID(), patients[1], users[0]]))).rejects.toThrow("foreign key");
  });

  it("the activity log can only grow, also for the owner of the database", async () => {
    await expect(asFirst((db) => db.query("UPDATE audit_log SET action = 'x'"))).rejects.toThrow("permission denied");
    await expect(asFirst((db) => db.query("DELETE FROM audit_log"))).rejects.toThrow("permission denied");
    for (const sql of ["UPDATE veya.audit_log SET action = 'x'", "DELETE FROM veya.audit_log", "TRUNCATE veya.audit_log"]) await expect(database.owner.query(sql)).rejects.toThrow("append-only");
  });

  it("does not store an IIN as a patient's number", async () => {
    await expect(asFirst((db) => db.query("INSERT INTO patients (clinic_id, id, number, name) VALUES ($1, $2, '010203500123', 'x')", [clinics[0], randomUUID()]))).rejects.toThrow("check constraint");
  });
});
