import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { response } from "../fixtures";
import { ADMIN_URL, startVeya, type Browser, type Veya } from "./setup";

describe.skipIf(!ADMIN_URL)("comparison mode: the doctor answers first", () => {
  let veya: Veya;
  let owner: Browser; let doctor: Browser; let nurse: Browser;
  let id = ""; let heatmap = "";
  const finding = { basis: "photo", photoOk: true, dr: "no", glaucoma: "yes", cataract: "no" };
  const open = async (person: Browser, screening = id) => (await person.call("GET", `/screenings/${screening}`)).body;
  const review = async (person: Browser, over = {}) => (await person.call("POST", `/screenings/${id}/reviews`, { ...finding, ...over })).status;
  const mode = (blindReview: boolean) => owner.call("PATCH", "/clinic", { blindReview });
  const table = async () => (await owner.call("GET", "/clinic/reviews.csv")).bytes.toString().trim().split("\r\n").map((line) => line.replace(/["\uFEFF]/g, "").split(","));

  beforeAll(async () => {
    veya = await startVeya();
    owner = await veya.clinic("owner@b.kz");
    doctor = await veya.colleague(owner, "doctor@b.kz", "doctor");
    nurse = await veya.colleague(owner, "nurse@b.kz", "nurse");
  });
  afterAll(() => veya.stop());

  it("is switched by an administrator and starts switched off", async () => {
    expect((await owner.call("GET", "/clinic")).body.blindReview).toBe(false);
    expect((await doctor.call("PATCH", "/clinic", { blindReview: true })).error).toBe("admins_only");
    expect((await mode(true)).status).toBe(204);
    expect((await owner.call("GET", "/clinic")).body).toMatchObject({ blindReview: true, name: "Clinic of owner@b.kz" });
  });

  it("no address gives the answer away before the finding", async () => {
    veya.ai.answers = [response({ glaucoma: ["positive", 0.9137] })];
    ({ id } = await veya.upload(nurse));
    await veya.work();
    heatmap = (await veya.database.owner.query("SELECT id FROM veya.screening_images WHERE kind = 'heatmap' AND screening_id = $1 LIMIT 1", [id])).rows[0].id;
    for (const person of [owner, doctor, nurse]) {
      const seen = await open(person);
      expect(seen).toMatchObject({ status: "done", hidden: true, needsDoctor: null, result: null, reviews: [] });
      const list = (await person.call("GET", "/screenings")).body;
      expect(list.items[0]).toMatchObject({ id, hidden: true, needsDoctor: null, result: null });
      expect(list.counts).toEqual({ all: 1, high: 0, normal: 0 });
      for (const risk of ["high", "normal"]) expect((await person.call("GET", `/screenings?risk=${risk}`)).body.items).toEqual([]);
      const stats = (await person.call("GET", "/stats")).body;
      expect(stats).toMatchObject({ highRisk: 0, dr: 0, glaucoma: 0, cataract: 0, total: 1 });
      expect(JSON.stringify([seen, list, stats])).not.toMatch(/0\.9137|heatmap|recommend/);
      expect((await person.call("GET", `/images/${heatmap}`)).error).toBe("not_found");
      expect((await person.call("GET", `/images/${seen.photoId}`)).status).toBe(200); // the photo itself is there to be judged
    }
  });

  it("opens for the doctor who answered and for the nurse, not for the next doctor", async () => {
    expect(await review(nurse)).toBe(403);
    expect(await review(doctor)).toBe(201);
    for (const person of [doctor, nurse]) expect(await open(person)).toMatchObject({ hidden: false, needsDoctor: true, result: { glaucoma: { probability: 0.9137 } }, reviews: [{ glaucoma: "yes" }] });
    expect((await doctor.call("GET", `/images/${heatmap}`)).status).toBe(200);
    expect(await open(owner)).toMatchObject({ hidden: true, result: null, reviews: [] }); // neither the AI's answer nor the colleague's
  });

  it("the table keeps the finding made before the answer, one line for each doctor", async () => {
    expect(await review(doctor, { glaucoma: "no" })).toBe(201); // changed his mind after seeing the AI
    let [header, ...rows] = await table();
    const column = (name: string) => rows.map((row) => row[header.indexOf(name)]);
    expect([column("ai_hidden"), column("doctor_glaucoma"), column("ai_glaucoma")]).toEqual([["true"], ["yes"], ["positive"]]);
    expect(await review(owner, { glaucoma: "unsure" })).toBe(201);
    [header, ...rows] = await table();
    expect([column("ai_hidden"), column("doctor_glaucoma")]).toEqual([["true", "true"], ["yes", "unsure"]]);
    expect(new Set(column("reviewer")).size).toBe(2);
    expect((await owner.call("GET", "/clinic")).body).toMatchObject({ reviewed: 1, blindReviewed: 1 });
  });

  it("switching it off does not open old answers, and new screenings are open at once", async () => {
    const { id: old } = await veya.upload(nurse);
    await veya.work();
    await mode(false);
    expect(await open(doctor, old)).toMatchObject({ hidden: true, result: null });
    const { id: fresh } = await veya.upload(nurse);
    await veya.work();
    expect(await open(doctor, fresh)).toMatchObject({ hidden: false, needsDoctor: false });
    const { entries } = (await owner.call("GET", "/clinic/audit")).body;
    expect(entries.map(({ action }: { action: string }) => action)).toEqual(expect.arrayContaining(["clinic.blind_on", "clinic.blind_off"]));
  });

  it("still tells at once that a better photo is needed, and that a photo is unreadable", async () => {
    await mode(true);
    const poor = response();
    veya.ai.answers = [{ ...poor, quality_hint: { retake_suggested: true } }, response({ quality: { ok: false, reason: "blurry" } })] as typeof veya.ai.answers;
    const first = await veya.upload(nurse); await veya.work();
    const second = await veya.upload(nurse); await veya.work();
    expect(await open(nurse, first.id)).toMatchObject({ hidden: true, retake: true, result: null });
    expect(await open(nurse, second.id)).toMatchObject({ hidden: false, status: "unreadable", problem: "blurry" });
  });
});
