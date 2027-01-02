import { readdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { base32, codeAt } from "../../server/code";
import { readConfig } from "../../server/config";
import { smtpMailer, type Mailer } from "../../server/mail";
import { cleanUp } from "../../server/queue";
import { createVault } from "../../server/vault";
import { beat, createAlarm, createWatch, findProblems, PROBLEMS, type Problem } from "../../server/watch";
import { ADMIN_URL, JPEG, PASSWORD, startVeya, type Browser, type Veya } from "./setup";

const [OLD, NEW] = ["11".repeat(32), "22".repeat(32)];

describe("the seal", () => {
  const photo = Buffer.from("a photo");
  it("hides the data, opens only in its own place and notices a changed byte", () => {
    const vault = createVault(OLD);
    const sealed = vault.seal(photo, "clinic/1");
    expect(sealed.includes(photo)).toBe(false);
    expect(vault.seal(photo, "clinic/1").equals(sealed)).toBe(false);
    expect(vault.open(sealed, "clinic/1").equals(photo)).toBe(true);
    expect(() => vault.open(sealed, "clinic/2")).toThrow();
    sealed[sealed.length - 1] ^= 1;
    expect(() => vault.open(sealed, "clinic/1")).toThrow();
  });
  it("a new key writes while the old one still reads, and a strange key says so", () => {
    const before = createVault(OLD).seal(photo, "a");
    const both = createVault(`${NEW}, ${OLD}`);
    expect(both.open(before, "a").equals(photo)).toBe(true);
    expect(createVault(NEW).open(both.seal(photo, "a"), "a").equals(photo)).toBe(true);
    expect(() => createVault(NEW).open(before, "a")).toThrow("another DATA_KEY");
    expect(() => createVault("short")).toThrow("64 hexadecimal digits");
  });
});

describe("the sign-in code", () => {
  // The secret and the codes of RFC 6238, appendix B, shortened to six digits.
  it.each([[59, "287082"], [1111111109, "081804"], [1234567890, "005924"], [20000000000, "353130"]])("at second %i is %s", (second, code) => {
    expect(codeAt(Buffer.from("12345678901234567890"), Math.floor(second / 30))).toBe(code);
  });
  it("writes the secret the way the apps read it", () => { expect(base32(Buffer.from("12345678901234567890"))).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"); });
});

describe.skipIf(!ADMIN_URL)("protection of a clinic", () => {
  let veya: Veya;
  const letters: { to: string; text: string }[] = [];
  const mailer: Mailer = {
    on: true,
    invite: async (to, token) => { letters.push({ to, text: token }); return true; },
    passwordReset: async (to, token) => { letters.push({ to, text: token }); return true; },
    send: async () => true,
  };
  beforeAll(async () => { veya = await startVeya({ mailer }); });
  afterAll(() => veya.stop());

  const BASE = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const fromBase32 = (text: string) => Buffer.from((text.split("").map((letter) => BASE.indexOf(letter).toString(2).padStart(5, "0")).join("").match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
  /** "shift": 30-second steps from now. Each code works once, so every sign-in of a test needs the next one. */
  const code = (secret: string, shift = 0) => codeAt(fromBase32(secret), Math.floor(Date.now() / 30_000) + shift);
  const turnOn = async (person: Browser) => {
    const { secret, address } = (await person.call("POST", "/me/code", { password: PASSWORD })).body;
    expect(address).toContain(`secret=${secret}`);
    const { status, body } = await person.call("PUT", "/me/code", { code: code(secret, -1) });
    expect(status).toBe(200);
    return { secret: secret as string, spare: body.spare as string[] };
  };
  const signIn = (email: string, given?: string) => veya.browser().call("POST", "/session", { email, password: PASSWORD, ...(given === undefined ? {} : { code: given }) });

  it("photos lie encrypted on the disk, and the clinic still sees them", async () => {
    const owner = await veya.clinic("owner@disk.kz");
    const { id } = await veya.upload(owner);
    await veya.work();
    const { clinic } = (await owner.call("GET", "/session")).body;
    const folder = path.join(veya.folder, clinic.id, id);
    const files = await readdir(folder);
    expect(files.length).toBeGreaterThanOrEqual(3); // the photo, the preview, a heatmap
    for (const file of files) {
      const saved = await readFile(path.join(folder, file));
      expect(saved.subarray(0, 5).toString()).toBe("VEYA1");
      expect(saved.includes(JPEG.subarray(20, 60))).toBe(false);
    }
    const { photoId } = (await owner.call("GET", `/screenings/${id}`)).body;
    expect((await owner.call("GET", `/images/${photoId}`)).bytes.equals(JPEG)).toBe(true);
    await writeFile(path.join(folder, photoId), JPEG); // a photo from before there was a key
    expect((await owner.call("GET", `/images/${photoId}`)).bytes.equals(JPEG)).toBe(true);
  });

  it("asks for the code after the password, and every code works once", async () => {
    const doctor = await veya.clinic("doctor@code.kz");
    const tablet = veya.browser();
    await tablet.call("POST", "/session", { email: "doctor@code.kz", password: PASSWORD });
    expect((await doctor.call("GET", "/session")).body.code).toBe("off");
    expect((await doctor.call("POST", "/me/code", { password: "wrong-password" })).error).toBe("wrong_password");
    expect((await doctor.call("PUT", "/me/code", { code: "123456" })).error).toBe("code_not_prepared");
    const { secret, spare } = await turnOn(doctor);
    expect((await doctor.call("GET", "/session")).body.code).toBe("on");
    expect((await tablet.call("GET", "/session")).status).toBe(401); // other devices sign in again, now with the code

    expect((await signIn("doctor@code.kz")).error).toBe("code_required");
    expect((await signIn("doctor@code.kz", "000000")).error).toBe("code_wrong");
    const next = code(secret);
    expect((await signIn("doctor@code.kz", next)).status).toBe(200);
    expect((await signIn("doctor@code.kz", next)).error).toBe("code_wrong");
    expect(spare).toHaveLength(8);
    expect((await signIn("doctor@code.kz", spare[0].toLowerCase())).status).toBe(200);
    expect((await signIn("doctor@code.kz", spare[0])).error).toBe("code_wrong");
    const stored = JSON.stringify((await veya.database.owner.query("SELECT u.totp_secret::text, r.code_hash FROM veya.users u JOIN veya.recovery_codes r ON r.user_id = u.id WHERE email = 'doctor@code.kz'")).rows);
    expect(stored).not.toContain(secret);
    expect(stored).not.toContain(fromBase32(secret).toString("hex"));
    expect(stored).not.toContain(spare[1].replaceAll("-", ""));

    expect((await doctor.call("POST", "/me/code", { password: PASSWORD })).error).toBe("code_is_on");
    expect((await doctor.call("POST", "/me/code/off", { password: PASSWORD })).error).toBe("code_required");
    expect((await doctor.call("POST", "/me/code/off", { password: PASSWORD, code: spare[2] })).status).toBe(204);
    expect((await signIn("doctor@code.kz")).status).toBe(200);
  });

  it("an invitation to a second clinic is not a way around the code", async () => {
    const doctor = await veya.clinic("doctor@two.kz");
    const { spare } = await turnOn(doctor);
    const other = await veya.clinic("owner@second.kz");
    const { token } = (await other.call("POST", "/clinic/invites", { email: "doctor@two.kz", role: "doctor" })).body;
    expect((await veya.browser().call("POST", "/invites/accept", { token, password: PASSWORD })).error).toBe("code_required");
    expect((await veya.browser().call("POST", "/invites/accept", { token, password: PASSWORD, code: spare[0] })).status).toBe(201);
    const { members } = (await other.call("GET", "/clinic")).body;
    const { id, codeOn } = members.find(({ email }: { email: string }) => email === "doctor@two.kz");
    expect(codeOn).toBe(true);
    expect((await other.call("DELETE", `/clinic/members/${id}/code`)).error).toBe("works_elsewhere");
  });

  it("an administrator helps a colleague who lost the phone, but nobody of another clinic", async () => {
    const owner = await veya.clinic("owner@lost.kz");
    const nurse = await veya.colleague(owner, "nurse@lost.kz", "nurse");
    const stranger = await veya.clinic("owner@strange.kz");
    await turnOn(nurse);
    const { id } = (await nurse.call("GET", "/session")).body.user;
    expect((await stranger.call("DELETE", `/clinic/members/${id}/code`)).error).toBe("not_found");
    expect((await signIn("nurse@lost.kz")).error).toBe("code_required");
    expect((await owner.call("DELETE", `/clinic/members/${id}/code`)).status).toBe(204);
    expect((await signIn("nurse@lost.kz")).status).toBe(200);
  });

  it("does not offer the code where there is no key", async () => {
    const open = await startVeya({ vault: null });
    try {
      const owner = await open.clinic("a@a.kz");
      expect((await owner.call("GET", "/session")).body.code).toBe("unavailable");
      expect((await owner.call("POST", "/me/code", { password: PASSWORD })).error).toBe("code_unavailable");
    } finally { await open.stop(); }
  });

  it("sends a link to a forgotten password, and does not tell who has an account", async () => {
    await veya.clinic("forgot@mail.kz");
    letters.length = 0;
    const ask = (email: string) => veya.browser().call("POST", "/password-resets", { email });
    const [known, unknown] = [await ask("Forgot@mail.kz"), await ask("nobody@mail.kz")];
    expect([known.status, known.body]).toEqual([unknown.status, unknown.body]);
    await vi.waitFor(() => expect(letters).toHaveLength(1));
    expect(letters[0].to).toBe("forgot@mail.kz");
    expect((await veya.browser().call("POST", "/password-resets/use", { token: letters[0].text, password: "another-password" })).status).toBe(200);
    expect((await veya.browser().call("POST", "/session", { email: "forgot@mail.kz", password: "another-password" })).status).toBe(200);
    for (let i = 0; i < 4; i++) await ask("forgot@mail.kz");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(letters.length).toBe(3); // no flood of letters: three in an hour
  });

  it("without a mail server there is no such request", async () => {
    const open = await startVeya();
    try { expect((await open.browser().call("POST", "/password-resets", { email: "a@a.kz" })).error).toBe("not_found"); } finally { await open.stop(); }
  });

  it("gives the clinic to another administrator, only with the owner's password", async () => {
    const owner = await veya.clinic("old@owner.kz");
    const admin = await veya.colleague(owner, "new@owner.kz", "admin");
    const doctor = await veya.colleague(owner, "doctor@owner.kz", "doctor");
    const idOf = async (person: Browser) => (await person.call("GET", "/session")).body.user.id;
    const give = (person: Browser, userId: string, password = PASSWORD) => person.call("POST", "/clinic/owner", { userId, password });
    expect((await give(admin, await idOf(admin))).error).toBe("owner_only");
    expect((await give(owner, await idOf(admin), "wrong-password")).error).toBe("wrong_password");
    expect((await give(owner, await idOf(doctor))).error).toBe("not_an_admin");
    expect((await give(owner, await idOf(admin))).body.role).toBe("admin");
    expect((await admin.call("GET", "/session")).body.role).toBe("owner");
    expect((await admin.call("PATCH", `/clinic/members/${await idOf(owner)}`, { active: false })).status).toBe(204);
  });

  it("removes screenings older than the clinic wants to keep, after a month for second thoughts", async () => {
    const owner = await veya.clinic("owner@keep.kz");
    const other = await veya.clinic("other@keep.kz");
    const old = new Date(Date.now() - 2 * 365.25 * 86_400_000).toISOString();
    const [gone, fresh, foreign] = [await veya.upload(owner, { takenAt: old }), await veya.upload(owner), await veya.upload(other, { takenAt: old })];
    await veya.work();
    expect((await owner.call("PATCH", "/clinic", { keepYears: 0 })).status).toBe(400);
    expect((await owner.call("PATCH", "/clinic", { keepYears: 1 })).status).toBe(204);
    expect((await owner.call("GET", "/clinic")).body.keepYears).toBe(1);
    await cleanUp(veya.pool, veya.tools.images);
    const ids = async (person: Browser) => (await person.call("GET", "/screenings")).body.items.map(({ id }: { id: string }) => id);
    expect(await ids(owner)).toEqual([fresh.id]);
    expect(await ids(other)).toEqual([foreign.id]);
    const left = () => veya.database.owner.query("SELECT 1 FROM veya.screenings WHERE id = $1", [gone.id]);
    expect((await left()).rowCount).toBe(1);
    await veya.database.owner.query("UPDATE veya.screenings SET deleted_at = now() - interval '31 days' WHERE id = $1", [gone.id]);
    await cleanUp(veya.pool, veya.tools.images);
    expect((await left()).rowCount).toBe(0);
    expect((await owner.call("PATCH", "/clinic", { keepYears: null })).status).toBe(204);
  });

  it("notices a silent worker, a slow queue, failures, a missing backup and a full disk", async () => {
    const open = await startVeya();
    const change = (sql: string) => open.database.owner.query(sql);
    const look = (free = 0.5) => findProblems({ pool: open.pool, imagesDir: open.folder, backups: true }, async () => free);
    try {
      expect(await look()).toEqual([]);
      await change("UPDATE veya.heartbeats SET at = now() - interval '2 days'");
      expect(await look()).toEqual(["worker", "backup"]);
      await beat(open.pool);
      expect(await look(0.05)).toEqual(["backup", "disk"]);
      await change("UPDATE veya.heartbeats SET at = now()");
      const owner = await open.clinic("owner@watch.kz");
      await open.upload(owner);
      await change("UPDATE veya.analysis_jobs SET created_at = now() - interval '40 minutes'");
      expect(await look()).toEqual(["queue"]);
      await change("DELETE FROM veya.analysis_jobs");
      for (let i = 0; i < 3; i++) await open.upload(owner);
      await change("UPDATE veya.screenings SET status = 'failed', finished_at = now()");
      expect(await look()).toEqual(["failures"]);
    } finally { await open.stop(); }
    expect(await look()).toEqual(["database"]);
  });
});

describe("messages about failures", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
  it("come once, again after a day, and when it is over", async () => {
    let found: Problem[] = []; let time = 0;
    const told: string[] = [];
    const look = createWatch(async () => found, async (text) => { told.push(text); }, () => time);
    const pass = async (minutes: number) => { for (let i = 0; i < minutes; i++) { time += 60_000; await look(); } };
    found = ["worker"]; await pass(1); found = []; await pass(5);
    expect(told).toEqual([]); // a restart
    found = ["worker"]; await pass(60);
    expect(told).toEqual([PROBLEMS.worker]);
    await pass(24 * 60);
    expect(told).toHaveLength(2);
    found = []; await pass(1);
    expect(told.at(-1)).toContain("Снова в порядке");
  });
  it("go to the mail and to Telegram, and a broken Telegram does not stop anything or show its token", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "error").mockImplementation((line) => { lines.push(line); });
    const ask = vi.fn(async () => { throw new Error("no way to https://api.telegram.org/botSECRET/"); });
    vi.stubGlobal("fetch", ask);
    const mail = vi.fn(async () => true);
    await createAlarm({ site: "https://veya.kz", email: "it@clinic.kz", telegram: { token: "SECRET", chat: "1" } }, mail)("Диск полон");
    expect(mail).toHaveBeenCalledWith("it@clinic.kz", "Veya: сервер", expect.stringContaining("Диск полон"));
    expect(ask).toHaveBeenCalledOnce();
    expect(lines.join()).toContain("telegram_failed");
    expect(lines.join()).not.toContain("SECRET");
  });
});

describe("letters", () => {
  /** The smallest mail server: says yes to everything and keeps what it was given. */
  const post = async () => {
    let got = "";
    const server = createServer((socket) => {
      let body = false;
      socket.write("220 test\r\n");
      socket.on("data", (chunk) => {
        const text = chunk.toString(); got += text;
        for (const line of text.split("\r\n")) {
          if (body) { if (line === ".") { body = false; socket.write("250 ok\r\n"); } continue; }
          if (/^EHLO|^MAIL|^RCPT|^RSET/.test(line)) socket.write("250 ok\r\n");
          else if (line === "DATA") { body = true; socket.write("354 go\r\n"); } else if (line === "QUIT") socket.end("221 bye\r\n");
        }
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return { url: `smtp://127.0.0.1:${(server.address() as AddressInfo).port}`, got: () => got, stop: () => server.close() };
  };
  it("carry the link in the reader's language", async () => {
    const box = await post();
    const mailer = smtpMailer({ url: box.url, from: "Veya <no-reply@veya.kz>", site: "https://veya.kz" });
    expect(await mailer.invite("doctor@a.kz", "TOKEN", "Жарық", "kk")).toBe(true);
    box.stop();
    expect(box.got()).toContain("RCPT TO:<doctor@a.kz>");
    const text = Buffer.from(box.got().split("base64")[1].split("\r\n\r\n")[1].replace(/\s/g, ""), "base64").toString();
    expect(text).toContain("Жарық сізді");
    expect(text).toContain("https://veya.kz/invite#TOKEN");
  });
  it("say honestly when the mail server is not there", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await smtpMailer({ url: "smtp://127.0.0.1:1", from: "a@a.kz", site: "x" }).passwordReset("b@a.kz", "t", 1, "ru")).toBe(false);
    expect(log.mock.calls.join()).not.toContain("b@a.kz");
    log.mockRestore();
  });
});

describe("settings", () => {
  it("real patients need a key for their photos", () => {
    expect(() => readConfig({ DATA_IN_KAZAKHSTAN: "yes" })).toThrow("DATA_KEY");
    expect(readConfig({ DATA_IN_KAZAKHSTAN: "yes", DATA_KEY: NEW, AI_URL: "http://ai:8000" }).realPatients).toBe(true);
  });
  it("letters and messages are off until they are set", () => {
    const config = readConfig({ DATA_KEY: NEW });
    expect([config.mailer.on, config.alerts.email, config.alerts.telegram]).toEqual([false, undefined, undefined]);
    expect(readConfig({ SMTP_URL: "smtps://a:b@mail.kz", ALERT_TELEGRAM_TOKEN: "t", ALERT_TELEGRAM_CHAT: "1" })).toMatchObject({ mailer: { on: true }, alerts: { telegram: { token: "t", chat: "1" } } });
  });
});
