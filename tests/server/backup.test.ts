import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inScope } from "../../server/db";
import { diskStore, screeningFolder } from "../../server/images";
import { createVault, sealedStore } from "../../server/vault";
import { ADMIN_URL, DATA_KEY, freshDatabase, JPEG, startVeya, type Veya } from "./setup";

const run = promisify(execFile);
const script = (name: string) => path.resolve(import.meta.dirname, "../../scripts", name);

describe.skipIf(!ADMIN_URL)("a backup", () => {
  let veya: Veya;
  let folder: string;
  let target: Awaited<ReturnType<typeof freshDatabase>>;
  const environment = (database: string, images: string) => {
    const { hostname, port, username, password } = new URL(ADMIN_URL!);
    return { ...process.env, PGHOST: hostname, PGPORT: port, PGUSER: username, PGPASSWORD: password, PGDATABASE: database, IMAGES_DIR: images, BACKUP_DIR: folder, DATA_KEY };
  };
  beforeAll(async () => { veya = await startVeya(); target = await freshDatabase(); folder = await mkdtemp(path.join(tmpdir(), "veya-backup-")); });
  afterAll(async () => { await target.drop(); await veya.stop(); await rm(folder, { recursive: true, force: true }); });

  it("brings the records, the photos and the isolation of clinics back into an empty database", async ({ skip }) => {
    const { rows: [{ version }] } = await veya.database.owner.query("SELECT current_setting('server_version_num')::int / 10000 AS version");
    const { stdout } = await run("pg_dump", ["--version"]);
    if (!stdout.includes(` ${version}.`)) skip(); // a newer pg_dump writes settings the server does not know
    const owner = await veya.clinic("owner@backup.kz");
    const { id } = await veya.upload(owner);
    const removed = await veya.upload(owner);
    await veya.work();
    const from = environment(veya.database.name, veya.folder);
    await run("sh", [script("backup.sh")], { env: from });

    // A screening that was removed for good must not live on in the copy of the photos.
    await veya.database.owner.query("DELETE FROM veya.screenings WHERE id = $1", [removed.id]);
    await new Promise((resolve) => setTimeout(resolve, 1_100)); // the name of a backup has seconds in it
    await run("sh", [script("backup.sh")], { env: from });
    const dumps = (await readdir(folder)).filter((name) => name.endsWith(".dump.enc")).sort();
    expect(dumps).toHaveLength(2);
    const copy = await readFile(path.join(folder, dumps[1]));
    expect([copy.subarray(0, 8).toString(), copy.includes("owner@backup.kz")]).toEqual(["Salted__", false]);
    expect((await veya.database.owner.query("SELECT at > now() - interval '1 minute' AS fresh FROM veya.heartbeats WHERE name = 'backup'")).rows[0].fresh).toBe(true);
    const { rows: [{ clinic_id: clinicId }] } = await veya.database.owner.query("SELECT clinic_id FROM veya.screenings");
    expect(await readdir(path.join(folder, "images", clinicId))).toEqual([id]);

    const images = path.join(folder, "restored");
    const to = environment(target.name, images);
    await expect(run("sh", [script("restore.sh"), path.join(folder, dumps[1])], { env: { ...to, DATA_KEY: "cd".repeat(32) } })).rejects.toThrow("Wrong DATA_KEY");
    await run("sh", [script("restore.sh"), path.join(folder, dumps[1])], { env: to });
    await expect(run("sh", [script("restore.sh"), path.join(folder, dumps[1])], { env: to })).rejects.toThrow("not empty");
    expect(await target.build()).toEqual([]);

    const app = target.asApp();
    expect((await app.query("SELECT 1 FROM veya.screenings")).rowCount).toBe(0); // nothing without a clinic
    await inScope(app, { clinicId }, async (db) => {
      expect((await db.query("SELECT id, status FROM screenings")).rows).toEqual([{ id, status: "done" }]);
      const { rows: [photo] } = await db.query("SELECT id FROM screening_images WHERE kind = 'photo'");
      expect((await sealedStore(diskStore(images), createVault(DATA_KEY)).get(`${screeningFolder(clinicId, id)}/${photo.id}`)).equals(JPEG)).toBe(true);
    });
  });
});
