import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cleanUp, processNext } from "../../server/queue";
import { response } from "../fixtures";
import { ADMIN_URL, JPEG, startVeya, type Browser, type Veya } from "./setup";

describe.skipIf(!ADMIN_URL)("screenings", () => {
  let veya: Veya;
  let owner: Browser; let doctor: Browser; let nurse: Browser; let stranger: Browser;
  beforeAll(async () => {
    veya = await startVeya();
    owner = await veya.clinic("owner@s.kz");
    doctor = await veya.colleague(owner, "doctor@s.kz", "doctor");
    nurse = await veya.colleague(owner, "nurse@s.kz", "nurse");
    stranger = await veya.clinic("owner@other.kz");
  });
  afterAll(() => veya.stop());
  const open = async (person: Browser, id: string) => (await person.call("GET", `/screenings/${id}`)).body;
  const jobIsDue = () => veya.database.owner.query("UPDATE veya.analysis_jobs SET run_after = now() WHERE state = 'waiting'");

  it("goes from the photo to the answer while nobody is watching", async () => {
    veya.ai.answers = [response({ glaucoma: ["positive", 0.9] })];
    const { id, patient } = await veya.upload(nurse, { patient: { id: randomUUID(), name: "Асель Тест" }, age: 61, notes: "note" });
    expect(patient.number).toBe("VE-00001");
    expect(await open(nurse, id)).toMatchObject({ status: "queued", analysed: 0, photos: 1 });
    expect(await veya.work()).toBe(1);

    const done = await open(doctor, id);
    expect(done).toMatchObject({ status: "done", needsDoctor: true, eye: "OD", age: 61, notes: "note", author: "The nurse", mine: false, reviewed: false, patient: { name: "Асель Тест", number: "VE-00001" } });
    expect(done.result.glaucoma).toEqual({ probability: 0.9, positive: true });
    expect(done.explanation.heatmaps.dr).toMatch(/^\/api\/images\//);
    expect((await doctor.call("GET", `/images/${done.imageId}`)).bytes.equals(JPEG)).toBe(true);
    expect((await doctor.call("GET", done.explanation.heatmaps.dr.slice(4))).bytes.equals(JPEG)).toBe(true);
    const { rows } = await veya.database.owner.query("SELECT model, model_version, thresholds, raw::text FROM veya.ai_results WHERE screening_id = $1", [id]);
    expect(rows[0]).toMatchObject({ model: "test", thresholds: { thresholds: { dr: 0.4 }, doubt_zones: { dr: [0.3, 0.4] } } });
    expect(rows[0].model_version).toMatch(/^[0-9a-f]{12}$/);
    expect(rows[0].raw).not.toContain("base64");
  });

  it("the same upload twice makes one screening", async () => {
    const id = randomUUID();
    const patient = { id: randomUUID(), name: "Twice" };
    const first = await veya.upload(nurse, { patient }, id);
    const second = await veya.upload(nurse, { patient }, id);
    expect(second.patient).toEqual(first.patient);
    expect(await veya.work()).toBe(1);
    expect((await nurse.call("GET", "/screenings?q=Twice")).body.items).toHaveLength(1);
  });

  it("does not start without the photo, without the consent or with something that is not a photo", async () => {
    const id = randomUUID();
    expect((await nurse.call("PUT", `/screenings/${id}`, veya.screening({ consent: false }))).error).toBe("invalid_input");
    await nurse.call("PUT", `/screenings/${id}`, veya.screening());
    expect((await nurse.call("POST", `/screenings/${id}/analyse`)).error).toBe("photos_missing");
    expect((await nurse.call("PUT", `/screenings/${id}/photo/0`, Buffer.from("<html>"))).error).toBe("not_an_image");
    expect((await nurse.call("PUT", `/screenings/${id}/photo/3`, JPEG)).error).toBe("not_found");
    expect((await nurse.call("PUT", `/screenings/${id}/photo/0`, Buffer.concat([JPEG, Buffer.alloc(9_000_000)]))).error).toBe("too_large");
  });

  it("refuses an IIN wherever a person can type", async () => {
    for (const over of [{ notes: "ИИН 010203500123" }, { patient: { id: randomUUID(), name: "A 010203500123" } }, { patient: { id: randomUUID(), name: "A", number: "010203500123" } }]) {
      expect((await nurse.call("PUT", `/screenings/${randomUUID()}`, veya.screening(over))).error).toBe("iin_not_allowed");
    }
  });

  it("never puts a photo into another patient's record", async () => {
    const mine = { id: randomUUID(), name: "Bolat", number: "C-7" };
    const first = await veya.upload(nurse, { patient: mine });
    expect((await veya.upload(nurse, { patient: { id: randomUUID(), name: " bolat ", number: "C-7" }, eye: "OS" })).patient.id).toBe(first.patient.id);
    const other = await veya.upload(nurse, { patient: { id: randomUUID(), name: "Dana", number: "C-7" } });
    expect(other.patient.id).not.toBe(first.patient.id);
    expect(other.patient.number).toMatch(/^VE-\d{5}$/);
    await veya.work();
  });

  it("gives two phones different numbers", async () => {
    const made = await Promise.all(Array.from({ length: 6 }, (_, i) => veya.upload(nurse, { patient: { id: randomUUID(), name: `Parallel ${i}` } })));
    expect(new Set(made.map(({ patient }) => patient.number)).size).toBe(6);
    await veya.work();
  });

  it("combines the frames of a video and never hides a sign seen on one of them", async () => {
    veya.ai.answers = [response(), response({ cataract: ["positive", 0.8] }), response()];
    const { id } = await veya.upload(nurse, { photos: 3 });
    await veya.work();
    expect(await open(nurse, id)).toMatchObject({ status: "done", needsDoctor: true, analysed: 3, video: { frames: 3, raised: ["cataract"] } });
  });

  it("an unreadable photo is an answer of its own", async () => {
    veya.ai.answers = [response({ quality: { ok: false, reason: "blurry" } })];
    const { id } = await veya.upload(nurse);
    await veya.work();
    expect(await open(nurse, id)).toMatchObject({ status: "unreadable", problem: "blurry", needsDoctor: null });
  });

  it("asks a sleeping AI server again, and continues with the frames that are left", async () => {
    veya.ai.answers = [response(), 503];
    const { id } = await veya.upload(nurse, { photos: 2 });
    await processNext(veya.tools);
    expect(await open(nurse, id)).toMatchObject({ status: "queued", analysed: 1 });
    expect(await veya.work()).toBe(0); // not at once
    await jobIsDue();
    const seen = veya.ai.seen;
    await veya.work();
    expect(veya.ai.seen - seen).toBe(1);
    expect((await open(nurse, id)).status).toBe("done");
  });

  it("gives up on a photo the AI refuses, and a person can start it again", async () => {
    veya.ai.answers = [422, 422];
    const { id } = await veya.upload(nurse);
    await veya.work(); await jobIsDue(); await veya.work();
    expect(await open(nurse, id)).toMatchObject({ status: "failed", problem: "ai_refused" });
    expect((await nurse.call("POST", `/screenings/${id}/analyse`)).status).toBe(202);
    await veya.work();
    expect((await open(nurse, id)).status).toBe("done");
  });

  it("sends one photo at a time, and another worker takes over from one that crashed", async () => {
    const { id } = await veya.upload(nurse);
    await veya.upload(nurse);
    const claim = () => veya.pool.query("SELECT * FROM veya.claim_job(1, 300)");
    const [a, b] = await Promise.all([claim(), claim()]);
    expect(a.rows.length + b.rows.length).toBe(1);
    await veya.database.owner.query("UPDATE veya.analysis_jobs SET locked_until = now() - interval '1 second' WHERE state = 'running'");
    expect(await veya.work()).toBe(2);
    expect((await open(nurse, id)).status).toBe("done");
  });

  it("counts what the clinic used", async () => {
    const { rows } = await veya.database.owner.query("SELECT count(*)::int AS n FROM veya.ai_results a JOIN veya.clinics c ON c.id = a.clinic_id WHERE c.name = 'Clinic of owner@s.kz'");
    expect((await owner.call("GET", "/clinic")).body.usage).toEqual({ plan: "pilot", limit: null, used: rows[0].n });
  });

  it("keeps the doctor's finding apart from the AI's answer", async () => {
    const { id } = await veya.upload(nurse);
    const finding = { basis: "exam", photoOk: true, dr: "yes", drGrade: 2, glaucoma: "no", cataract: "unsure", comment: "ok" };
    expect((await doctor.call("POST", `/screenings/${id}/reviews`, finding)).error).toBe("not_finished");
    await veya.work();
    expect((await nurse.call("POST", `/screenings/${id}/reviews`, finding)).error).toBe("doctors_only");
    expect((await doctor.call("POST", `/screenings/${id}/reviews`, { ...finding, dr: "no" })).error).toBe("grade_without_dr");
    expect((await doctor.call("POST", `/screenings/${id}/reviews`, finding)).status).toBe(201);
    expect((await doctor.call("POST", `/screenings/${id}/reviews`, { ...finding, drGrade: 3 })).status).toBe(201);
    const seen = await open(nurse, id);
    expect(seen.reviews.map((item: { drGrade: number }) => item.drGrade)).toEqual([3, 2]);
    expect(seen).toMatchObject({ needsDoctor: false, reviewed: true }); // the AI said "no" and that stays
    const csv = (await owner.call("GET", "/clinic/reviews.csv")).bytes.toString();
    expect(csv.split("\r\n")).toHaveLength(2);
    expect(csv).toContain('"negative"');
    expect(csv).toContain('"yes","3"');
    expect(csv).not.toContain("Test Patient");
  });

  it("a nurse sees her own screenings, doctors the whole clinic, other clinics nothing", async () => {
    const nurse2 = await veya.colleague(owner, "nurse2@s.kz", "nurse");
    const { id } = await veya.upload(nurse, { patient: { id: randomUUID(), name: "Secret Patient" } });
    await veya.work();
    const { imageId, patient } = await open(nurse, id);
    for (const person of [nurse2, stranger]) {
      for (const [method, address] of [["GET", `/screenings/${id}`], ["DELETE", `/screenings/${id}`], ["POST", `/screenings/${id}/analyse`], ["POST", `/screenings/${id}/opened`], ["GET", `/images/${imageId}`]]) expect((await person.call(method, address)).error, `${method} ${address}`).toBe("not_found");
      expect((await person.call("GET", "/screenings?q=Secret")).body.items).toHaveLength(0);
    }
    expect((await stranger.call("PUT", `/screenings/${id}/photo/0`, JPEG)).error).toBe("not_found");
    expect((await stranger.call("POST", `/screenings/${id}/reviews`, { basis: "photo", photoOk: true, dr: "no", glaucoma: "no", cataract: "no" })).error).toBe("not_found");
    expect((await stranger.call("DELETE", `/patients/${patient.id}`)).error).toBe("not_found");
    expect((await stranger.call("GET", "/patients?q=Secret")).body.patients).toEqual([]);
    expect((await stranger.call("GET", "/stats")).body).toMatchObject({ total: 0, todayCount: 0 });
    expect((await stranger.call("PUT", `/screenings/${id}`, veya.screening())).status).toBe(201); // the same id in another clinic is another record
    expect((await open(doctor, id)).patient.name).toBe("Secret Patient");
    expect((await doctor.call("DELETE", `/screenings/${id}`)).error).toBe("not_yours");
  });

  it("staff and devices of another clinic cannot be touched", async () => {
    const { id } = (await doctor.call("GET", "/session")).body.user;
    expect((await stranger.call("PATCH", `/clinic/members/${id}`, { active: false })).error).toBe("not_found");
    expect((await stranger.call("POST", `/clinic/members/${id}/password-reset`)).error).toBe("not_found");
    const device = (await owner.call("POST", "/devices", { phone: "iPhone 13", lens: "20D", adapterVersion: "v41" })).body;
    expect((await nurse.call("GET", "/devices")).body.devices).toEqual([device]);
    expect((await stranger.call("DELETE", `/devices/${device.id}`)).error).toBe("not_found");
    expect((await stranger.call("PUT", `/screenings/${randomUUID()}`, veya.screening({ deviceId: device.id }))).error).toBe("invalid_input");
    await veya.upload(nurse, { deviceId: device.id });
    await veya.work();
  });

  it("history: search, filter and pages", async () => {
    const other = await veya.clinic("pages@s.kz");
    const start = Date.now();
    for (let i = 0; i < 53; i++) {
      const body = { recordId: `r${i}`, patient: { name: i % 2 ? "Odd" : "Even", number: `N-${i}` }, eye: "OD", language: "ru", takenAt: new Date(start - i * 1000).toISOString(), result: response({ dr: i % 2 ? ["positive", 0.9] : ["negative", 0.1] }).result };
      expect((await other.call("POST", "/screenings/import", body)).status).toBe(201);
    }
    const first = (await other.call("GET", "/screenings")).body;
    expect(first.counts).toEqual({ all: 53, high: 26, normal: 27 });
    expect(first.items).toHaveLength(50);
    const second = (await other.call("GET", `/screenings?before=${encodeURIComponent(first.next)}`)).body;
    expect(second.items.map((item: { patient: { number: string } }) => item.patient.number)).toEqual(["N-50", "N-51", "N-52"]);
    expect(second.next).toBeNull();
    expect((await other.call("GET", "/screenings?risk=high&q=even")).body.items).toHaveLength(0);
    expect((await other.call("GET", "/screenings?q=N-52")).body.items).toHaveLength(1);
    expect((await other.call("GET", "/stats")).body).toMatchObject({ total: 53, highRisk: 26, dr: 26, glaucoma: 0 });
  });

  it("moves old browser history once and leaves the IIN behind", async () => {
    const other = await veya.clinic("import@s.kz");
    const { result, explanation } = response({ glaucoma: ["positive", 0.7] });
    const body = { recordId: "local-1", patient: { name: "Old Patient 010203500123", number: "010203500123" }, eye: "OS", language: "ru", takenAt: "2026-12-01T10:00:00.000Z", notes: "ИИН 010203500123", result, explanation, preview: `data:image/jpeg;base64,${JPEG.toString("base64")}` };
    expect((await other.call("POST", "/screenings/import", body)).body.added).toBe(true);
    expect((await other.call("POST", "/screenings/import", body)).body.added).toBe(false);
    const { items } = (await other.call("GET", "/screenings")).body;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ patient: { name: "Old Patient", number: "VE-00001" }, notes: "ИИН", needsDoctor: true, status: "done" });
    expect((await other.call("GET", `/images/${items[0].imageId}`)).bytes.equals(JPEG)).toBe(true);
    expect((await other.call("GET", "/clinic")).body.usage.used).toBe(0);
    expect((await other.call("POST", "/screenings/import", { ...body, recordId: "2", result: {} })).error).toBe("invalid_input");
  });

  it("a deleted screening disappears at once, does not come back, and its files go a month later", async () => {
    const id = randomUUID();
    const patient = { id: randomUUID(), name: "Gone" };
    await veya.upload(nurse, { patient }, id);
    const { clinic } = (await nurse.call("GET", "/session")).body;
    const files = async () => (await readdir(`${veya.folder}/${clinic.id}/${id}`).catch(() => [])).length;
    expect(await files()).toBe(2);
    expect((await nurse.call("DELETE", `/screenings/${id}`)).status).toBe(204);
    expect(await veya.work()).toBe(0); // the queue forgets it as well
    expect((await nurse.call("GET", `/screenings/${id}`)).error).toBe("not_found");
    expect((await nurse.call("PUT", `/screenings/${id}`, veya.screening({ patient }))).error).toBe("deleted");
    expect(await cleanUp(veya.pool, veya.tools.images)).toBe(0);
    await veya.database.owner.query("UPDATE veya.screenings SET deleted_at = now() - interval '31 days' WHERE id = $1", [id]);
    expect(await cleanUp(veya.pool, veya.tools.images)).toBe(1);
    expect(await files()).toBe(0);
    expect((await veya.database.owner.query("SELECT 1 FROM veya.patients WHERE id = $1", [patient.id])).rowCount).toBe(0);
  });

  it("an administrator removes a patient with all screenings", async () => {
    const { id, patient } = await veya.upload(nurse, { patient: { id: randomUUID(), name: "Withdrawn" } });
    expect((await doctor.call("DELETE", `/patients/${patient.id}`)).error).toBe("admins_only");
    expect((await owner.call("DELETE", `/patients/${patient.id}`)).status).toBe(204);
    expect((await nurse.call("GET", `/screenings/${id}`)).error).toBe("not_found");
    expect((await nurse.call("GET", "/patients?q=Withdrawn")).body.patients).toEqual([]);
  });

  it("writes down who opened a screening", async () => {
    const { id } = await veya.upload(nurse);
    await doctor.call("POST", `/screenings/${id}/opened`);
    expect((await owner.call("GET", "/clinic/audit")).body.entries[0]).toMatchObject({ action: "screening.open", target: id, user: "The doctor" });
    await veya.work();
  });

  it("answers in one shape when something is wrong", async () => {
    const wrong = await nurse.call("PUT", `/screenings/${randomUUID()}`, veya.screening({ eye: "XX", age: 500 }));
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toEqual({ code: "invalid_input", fields: ["eye", "age"], requestId: expect.any(String) });
    expect((await nurse.call("GET", "/nothing")).body.error.code).toBe("not_found");
    expect((await nurse.call("GET", "/screenings/1;DROP TABLE veya.users")).error).toBe("invalid_input");
    expect((await nurse.call("PATCH", "/me", { name: "x".repeat(70_000) })).error).toBe("too_large");
  });
});
