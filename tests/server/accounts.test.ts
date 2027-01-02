import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, PASSWORD, startVeya, type Veya } from "./setup";

describe.skipIf(!ADMIN_URL)("accounts", () => {
  let veya: Veya;
  beforeAll(async () => { veya = await startVeya(); });
  afterAll(() => veya.stop());

  it("says what the page has to know before the sign-in", async () => {
    expect((await veya.browser().call("GET", "/status")).body).toEqual({ service: "veya", database: "ok", signup: "code", mail: false, realPatients: true });
  });

  it("registers a clinic only with the right code, and an email only once", async () => {
    const form = { clinic: "X", name: "X", email: "first@a.kz", password: PASSWORD };
    expect((await veya.browser().call("POST", "/clinics", { ...form, code: "guess" })).error).toBe("wrong_code");
    const made = await veya.browser().call("POST", "/clinics", { ...form, code: "secret-code" });
    expect(made.body).toMatchObject({ user: { email: "first@a.kz" }, clinic: { name: "X" }, role: "owner", clinics: [{ name: "X" }] });
    expect((await veya.browser().call("POST", "/clinics", { ...form, code: "secret-code" })).error).toBe("email_taken");
    expect((await veya.browser().call("POST", "/clinics", { ...form, email: "b@a.kz", password: "short", code: "secret-code" })).error).toBe("password_too_short");
  });

  it("protects the session cookie and never shows or stores the password", async () => {
    await veya.clinic("cookie@a.kz");
    const login = await veya.browser().call("POST", "/session", { email: " Cookie@A.kz", password: PASSWORD });
    expect(login.status).toBe(200);
    for (const part of [/^__Host-veya=/, /HttpOnly/, /Secure/, /SameSite=Lax/, /Path=\//]) expect(login.set).toMatch(part);
    expect(JSON.stringify(login.body)).not.toMatch(/scrypt|hash/i);
    const token = login.set!.split(/[=;]/)[1];
    const stored = await veya.database.owner.query("SELECT u.password_hash, s.token_hash FROM veya.users u JOIN veya.sessions s ON s.user_id = u.id WHERE u.email = 'cookie@a.kz'");
    expect(JSON.stringify(stored.rows)).not.toContain(PASSWORD);
    expect(JSON.stringify(stored.rows)).not.toContain(token);
  });

  it("refuses requests without a sign-in, without our header and from another website", async () => {
    for (const address of ["/session", "/clinic", "/screenings", "/patients?q=ab", "/stats", "/devices", "/clinic/audit", "/clinic/reviews.csv"]) expect((await veya.browser().call("GET", address)).error).toBe("not_signed_in");
    const owner = await veya.clinic("csrf@a.kz");
    expect((await owner.call("PATCH", "/me", { name: "Y" }, {})).error).toBe("foreign_request");
    expect((await owner.call("PATCH", "/me", { name: "Y" }, { "X-Veya": "1", Origin: "https://evil.example" })).error).toBe("foreign_request");
    expect((await owner.call("PATCH", "/me", { name: "Y" })).body.user.name).toBe("Y");
  });

  it("stops password guessing without locking out the doctor at another address", async () => {
    await veya.clinic("guess@a.kz");
    const stranger = veya.browser();
    for (let i = 0; i < 8; i++) expect((await stranger.call("POST", "/session", { email: "guess@a.kz", password: "guess" })).error).toBe("wrong_credentials");
    expect((await stranger.call("POST", "/session", { email: "guess@a.kz", password: PASSWORD })).error).toBe("too_many_attempts");
    expect((await veya.browser().call("POST", "/session", { email: "guess@a.kz", password: PASSWORD })).status).toBe(200);
  });

  it("an unknown email and a wrong password give the same answer", async () => {
    expect((await veya.browser().call("POST", "/session", { email: "nobody@a.kz", password: PASSWORD })).error).toBe("wrong_credentials");
  });

  it("invites a colleague by a link that works once", async () => {
    const owner = await veya.clinic("owner@inv.kz");
    const { body } = await owner.call("POST", "/clinic/invites", { email: "Doctor@inv.kz", role: "doctor" });
    expect(body.emailed).toBe(false);
    const doctor = veya.browser();
    expect((await doctor.call("POST", "/invites/lookup", { token: body.token })).body).toEqual({ clinic: "Clinic of owner@inv.kz", email: "doctor@inv.kz", role: "doctor", hasAccount: false });
    expect((await doctor.call("POST", "/invites/accept", { token: body.token, name: "D", password: "short" })).status).toBe(400);
    expect((await doctor.call("POST", "/invites/accept", { token: body.token, name: "D", password: PASSWORD })).body.role).toBe("doctor");
    expect((await veya.browser().call("POST", "/invites/accept", { token: body.token, name: "E", password: PASSWORD })).error).toBe("link_expired");
    expect((await owner.call("POST", "/clinic/invites", { email: "doctor@inv.kz", role: "nurse" })).error).toBe("already_member");
  });

  it("a revoked, replaced or expired invitation does not work", async () => {
    const owner = await veya.clinic("owner@rev.kz");
    const invite = async () => (await owner.call("POST", "/clinic/invites", { email: "n@rev.kz", role: "nurse" })).body.token;
    const first = await invite();
    const second = await invite();
    expect((await veya.browser().call("POST", "/invites/lookup", { token: first })).error).toBe("link_expired");
    const { invites } = (await owner.call("GET", "/clinic")).body;
    expect(invites).toHaveLength(1);
    expect((await owner.call("DELETE", `/clinic/invites/${invites[0].id}`)).status).toBe(204);
    expect((await veya.browser().call("POST", "/invites/lookup", { token: second })).error).toBe("link_expired");
    const third = await invite();
    await veya.database.owner.query("UPDATE veya.invites SET expires_at = now() - interval '1 minute' WHERE email = 'n@rev.kz'");
    expect((await veya.browser().call("POST", "/invites/lookup", { token: third })).error).toBe("link_expired");
  });

  it("one person may work in two clinics, and joins the second one only with their own password", async () => {
    const a = await veya.clinic("a@two.kz");
    const b = await veya.clinic("b@two.kz");
    const doctor = await veya.colleague(a, "doc@two.kz", "doctor");
    const { token } = (await b.call("POST", "/clinic/invites", { email: "doc@two.kz", role: "nurse" })).body;
    expect((await veya.browser().call("POST", "/invites/accept", { token, password: "someone-elses" })).error).toBe("wrong_password");
    expect((await veya.browser().call("POST", "/invites/accept", { token, password: PASSWORD })).body.clinics).toHaveLength(2);
    const { clinics, clinic } = (await doctor.call("GET", "/session")).body;
    const other = clinics.find((item: { id: string }) => item.id !== clinic.id);
    expect((await doctor.call("PUT", "/session/clinic", { clinicId: other.id })).body).toMatchObject({ clinic: { id: other.id }, role: "nurse" });
    const { members } = (await a.call("GET", "/clinic")).body;
    const id = members.find((member: { role: string }) => member.role === "doctor").id;
    expect((await a.call("POST", `/clinic/members/${id}/password-reset`)).error).toBe("works_elsewhere"); // the link would open clinic B too
  });

  it("nobody can switch to a clinic they do not work in", async () => {
    const a = await veya.clinic("a@switch.kz");
    const b = await veya.clinic("b@switch.kz");
    const { clinic } = (await b.call("GET", "/session")).body;
    expect((await a.call("PUT", "/session/clinic", { clinicId: clinic.id })).error).toBe("not_found");
  });

  it("follows the roles", async () => {
    const owner = await veya.clinic("owner@roles.kz");
    const admin = await veya.colleague(owner, "admin@roles.kz", "admin");
    const admin2 = await veya.colleague(owner, "admin2@roles.kz", "admin");
    const doctor = await veya.colleague(admin, "doctor@roles.kz", "doctor");
    const nurse = await veya.colleague(admin, "nurse@roles.kz", "nurse");
    const idOf = async (browser: typeof owner) => (await browser.call("GET", "/session")).body.user.id;
    for (const person of [doctor, nurse]) {
      for (const [method, address] of [["GET", "/clinic"], ["GET", "/clinic/audit"], ["GET", "/clinic/reviews.csv"], ["PATCH", "/clinic"], ["POST", "/clinic/invites"], ["PATCH", `/clinic/members/${await idOf(nurse)}`], ["POST", "/devices"]]) expect((await person.call(method, address, method === "GET" ? undefined : {})).error).toBe("admins_only");
    }
    expect((await admin.call("POST", "/clinic/invites", { email: "x@roles.kz", role: "admin" })).error).toBe("role_not_allowed");
    expect((await admin.call("PATCH", `/clinic/members/${await idOf(doctor)}`, { role: "admin" })).error).toBe("role_not_allowed");
    for (const person of [owner, admin, admin2]) expect((await admin.call("PATCH", `/clinic/members/${await idOf(person)}`, { active: false })).error).toBe("role_not_allowed");
    expect((await admin.call("POST", `/clinic/members/${await idOf(owner)}/password-reset`)).error).toBe("role_not_allowed");
    expect((await owner.call("PATCH", `/clinic/members/${await idOf(admin2)}`, { role: "doctor" })).status).toBe(204);
    expect((await admin2.call("GET", "/session")).body.role).toBe("doctor"); // at once, without a new sign-in
  });

  it("switching a colleague off ends their work at once", async () => {
    const owner = await veya.clinic("owner@off.kz");
    const doctor = await veya.colleague(owner, "doctor@off.kz", "doctor");
    const { id } = (await doctor.call("GET", "/session")).body.user;
    expect((await owner.call("PATCH", `/clinic/members/${id}`, { active: false })).status).toBe(204);
    expect((await doctor.call("GET", "/screenings")).status).toBe(401);
    expect((await veya.browser().call("POST", "/session", { email: "doctor@off.kz", password: PASSWORD })).error).toBe("no_clinic");
    await owner.call("PATCH", `/clinic/members/${id}`, { active: true });
    expect((await veya.browser().call("POST", "/session", { email: "doctor@off.kz", password: PASSWORD })).status).toBe(200);
  });

  it("changes a password, resets a forgotten one by a one-time link, and ends the other sessions", async () => {
    const owner = await veya.clinic("owner@pw.kz");
    const doctor = await veya.colleague(owner, "doctor@pw.kz", "doctor");
    const phone = veya.browser();
    await phone.call("POST", "/session", { email: "doctor@pw.kz", password: PASSWORD });
    expect((await doctor.call("PUT", "/me/password", { current: "wrong", next: "new-password-1" })).error).toBe("wrong_password");
    expect((await doctor.call("PUT", "/me/password", { current: PASSWORD, next: "new-password-1" })).status).toBe(204);
    expect((await phone.call("GET", "/session")).status).toBe(401);
    expect((await doctor.call("GET", "/session")).status).toBe(200);

    const { id } = (await doctor.call("GET", "/session")).body.user;
    const { token } = (await owner.call("POST", `/clinic/members/${id}/password-reset`)).body;
    expect((await veya.browser().call("POST", "/password-resets/use", { token, password: "third-password" })).body.email).toBe("doctor@pw.kz");
    expect((await doctor.call("GET", "/session")).status).toBe(401);
    expect((await veya.browser().call("POST", "/password-resets/use", { token, password: "fourth-password" })).error).toBe("link_expired");
    expect((await veya.browser().call("POST", "/session", { email: "doctor@pw.kz", password: "third-password" })).status).toBe(200);
  });

  it("signs out", async () => {
    const owner = await veya.clinic("owner@out.kz");
    const { cookie } = owner;
    expect((await owner.call("DELETE", "/session")).status).toBe(204);
    owner.cookie = cookie;
    expect((await owner.call("GET", "/session")).status).toBe(401);
  });

  it("writes the activity log without names and emails", async () => {
    const owner = await veya.clinic("owner@log.kz");
    await veya.colleague(owner, "doctor@log.kz", "doctor");
    const { entries } = (await owner.call("GET", "/clinic/audit")).body;
    expect(entries.map((entry: { action: string }) => entry.action)).toEqual(["invite.accept", "invite.create", "clinic.create"]);
    expect(JSON.stringify(entries.map((entry: { target: string }) => entry.target))).not.toContain("@");
  });
});
