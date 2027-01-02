import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { codeAt } from "../../server/code";
import { response } from "../fixtures";
import { ADMIN_URL, PASSWORD, startVeya, type Veya } from "../server/setup";

// The whole way through the product in real browsers: a clinic, a doctor, a nurse, a patient, a photo, an answer.
const SITE = path.resolve(import.meta.dirname, "../../dist/public");
const PHOTO = path.resolve(import.meta.dirname, "drawn-eye.jpg"); // a drawing, not a patient
const fromBase32 = (text: string) => Buffer.from((text.split("").map((letter) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(letter).toString(2).padStart(5, "0")).join("").match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
const PICTURES = process.env.PICTURES_DIR; // set it to keep pictures of the screens

describe.skipIf(!ADMIN_URL)("a clinic", () => {
  let veya: Veya;
  let browser: Browser;
  const contexts: BrowserContext[] = [];
  beforeAll(async () => {
    veya = await startVeya({ realPatients: false }, SITE);
    browser = await chromium.launch({ channel: "chrome" });
    if (PICTURES) await mkdir(PICTURES, { recursive: true });
  });
  afterAll(async () => { await browser?.close(); await veya?.stop(); });

  const device = async (size: "phone" | "desk") => {
    const context = await browser.newContext(size === "phone" ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : { viewport: { width: 1280, height: 860 } });
    await context.addInitScript(() => localStorage.setItem("veya_language", "ru"));
    contexts.push(context);
    return context;
  };
  const open = async (context: BrowserContext, address = "/") => {
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on("dialog", (dialog) => void dialog.accept());
    await page.goto(veya.address + address);
    return page;
  };
  const picture = async (page: Page, name: string) => { if (PICTURES) { await page.waitForTimeout(700); await page.screenshot({ path: path.join(PICTURES, `${name}.png`) }); } };
  const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).filter({ visible: true });
  const menu = (page: Page, tab: string) => page.locator(`[data-nav=${tab}]`).filter({ visible: true }).click();
  const invite = async (page: Page, email: string, role: string) => {
    await button(page, "Пригласить").click();
    await page.getByLabel("Email").fill(email);
    await page.getByRole("radio", { name: role, exact: true }).click();
    await button(page, "Создать ссылку").click();
    await page.getByText(email).first().waitFor();
    return (await page.locator(".clinic-link code").innerText()).replace(veya.address, "");
  };
  const join = async (page: Page, name: string) => {
    await page.getByText("приглашает вас").waitFor();
    expect(page.url()).toBe(`${veya.address}/`); // the token is gone from the address bar
    await page.getByLabel("Ваше имя").fill(name);
    await page.getByLabel("Пароль").fill(PASSWORD);
    await button(page, "Присоединиться").click();
    await page.getByRole("heading", { name: "Скрининг сетчатки прямо на приёме" }).waitFor();
  };
  const screen = async (page: Page, patient: string) => {
    await menu(page, "analysis");
    await page.getByLabel("Имя пациента").fill(patient);
    await page.getByLabel("Возраст").fill("61");
    await page.getByLabel(/Пациент согласен/).check();
    await button(page, "Продолжить к снимку").click();
    await page.locator('input[type="file"]').setInputFiles(PHOTO);
    await button(page, "Запустить AI-скрининг").click();
  };
  const row = (page: Page, patient: string) => page.locator(".patient-row").filter({ hasText: patient });

  let owner: Page; let nursePhone: BrowserContext; let doctor: Page; let nurseLink = "";

  it("is registered, and no example patients are in it", async () => {
    owner = await open(await device("desk"));
    await button(owner, "Зарегистрировать клинику").click();
    await owner.getByText("только выдуманных пациентов").waitFor();
    await owner.getByLabel("Клиника или больница").fill("Клиника «Жарық»");
    await owner.getByLabel("Ваше имя").fill("Сауле Ахметова");
    await owner.getByLabel("Email").fill("owner@zharyq.kz");
    await owner.getByLabel("Пароль").fill(PASSWORD);
    await picture(owner, "Бэкенд 1 — регистрация клиники");
    await owner.getByLabel("Код регистрации").fill("wrong");
    await button(owner, "Зарегистрировать клинику").click();
    await owner.getByText("Неверный код регистрации.").waitFor();
    await owner.getByLabel("Код регистрации").fill("secret-code");
    await button(owner, "Зарегистрировать клинику").click();
    await owner.getByText("Скринингов пока нет").waitFor();
    expect(await owner.getByText("Демо").count()).toBe(0);
    await owner.reload();
    await owner.getByText("Скринингов пока нет").waitFor(); // still signed in
  });

  it("invites a doctor and a nurse by links", async () => {
    await menu(owner, "clinic");
    const doctorLink = await invite(owner, "doctor@zharyq.kz", "Врач");
    nurseLink = await invite(owner, "nurse@zharyq.kz", "Медсестра");
    doctor = await open(await device("desk"), doctorLink);
    await join(doctor, "Ерлан Сапаров");
    expect(await doctor.locator("[data-nav=clinic]").count()).toBe(0);
    nursePhone = await device("phone");
    await join(await open(nursePhone, nurseLink), "Айгуль Нурланова");
  });

  it("a phone and an adapter are added and chosen", async () => {
    await button(owner, "Добавить").click();
    await owner.getByLabel("Телефон", { exact: true }).fill("iPhone 13");
    await owner.getByLabel("Линза").fill("20D");
    await owner.getByLabel("Версия насадки").fill("v41");
    await button(owner, "Сохранить").click();
    await owner.getByText("20D, v41").waitFor();
    const nurse = nursePhone.pages()[0];
    await menu(nurse, "profile");
    await nurse.getByLabel("Телефон и насадка на этом устройстве").selectOption({ label: "iPhone 13, 20D, v41" });
  });

  it("the answer arrives although the page was closed during the analysis", async () => {
    veya.ai.answers = [response({ glaucoma: ["positive", 0.86] })];
    const nurse = nursePhone.pages()[0];
    await screen(nurse, "Динара Тестова");
    await nurse.getByText("Страницу можно закрыть").waitFor();
    await picture(nurse, "Бэкенд 2 — анализ идёт на сервере");
    await nurse.close();
    expect(await veya.work()).toBe(1);

    const again = await open(nursePhone);
    await menu(again, "history");
    await row(again, "Динара Тестова").filter({ hasText: "Высокий риск" }).click();
    await again.getByText("Выявлены признаки глаукомы").first().waitFor();
    const { rows } = await veya.database.owner.query("SELECT d.phone, s.age FROM veya.screenings s JOIN veya.devices d ON d.id = s.device_id");
    expect(rows).toEqual([{ phone: "iPhone 13", age: 61 }]);
  });

  it("the doctor writes down a finding of their own", async () => {
    await menu(doctor, "history");
    await row(doctor, "Динара Тестова").click();
    const card = doctor.locator(".review");
    const choose = (question: string, answer: string) => card.getByRole("radiogroup", { name: question }).getByRole("radio", { name: answer, exact: true }).click();
    await choose("На основании", "Осмотра глаза");
    await choose("Снимок пригоден?", "Да");
    await choose("Диабетическая ретинопатия", "Да");
    await choose("Стадия ретинопатии", "2");
    await choose("Глаукома", "Да");
    await choose("Катаракта", "Нет");
    await card.scrollIntoViewIfNeeded();
    await picture(doctor, "Бэкенд 3 — заключение врача");
    await card.getByRole("button", { name: "Сохранить заключение" }).click();
    await card.getByText("Ерлан Сапаров").waitFor();
    const { rows } = await veya.database.owner.query("SELECT s.dr AS ai, r.dr AS doctor, r.dr_grade, r.basis FROM veya.doctor_reviews r JOIN veya.screenings s ON s.id = r.screening_id");
    expect(rows).toEqual([{ ai: "negative", doctor: "yes", dr_grade: 2, basis: "exam" }]);
  });

  it("the report has the photo in it", async () => {
    const [file] = await Promise.all([doctor.waitForEvent("download"), button(doctor, "Экспорт PDF-отчёта").click()]);
    const pdf = (await readFile(await file.path())).toString("latin1");
    expect(pdf.startsWith("%PDF")).toBe(true);
    expect(pdf.match(/\/Subtype \/Image/g)?.length).toBe(2); // the photo and the heatmap
    await button(doctor, "Закрыть").click();
  });

  it("a screening made without a connection waits on the phone and goes by itself", async () => {
    const nurse = nursePhone.pages()[0];
    await button(nurse, "Закрыть").click();
    await nursePhone.setOffline(true);
    await screen(nurse, "Без Связи");
    await nurse.getByText("Скрининг сохранён на этом устройстве").waitFor();
    await button(nurse, "Следующий пациент").click();
    await menu(nurse, "history");
    await row(nurse, "Без Связи").filter({ hasText: "Ждёт отправки" }).waitFor();
    await picture(nurse, "Бэкенд 4 — без интернета скрининг ждёт отправки");
    await nursePhone.setOffline(false);
    await row(nurse, "Без Связи").filter({ hasText: "Анализируется" }).waitFor();
    await veya.work();
    await row(nurse, "Без Связи").filter({ hasText: "Норма" }).waitFor();
  });

  it("a known patient is found by name and keeps one record", async () => {
    const nurse = nursePhone.pages()[0];
    await menu(nurse, "analysis");
    await nurse.getByLabel("Имя пациента").pressSequentially("Динара");
    await nurse.locator('#known-patients option[value="Динара Тестова, VE-00001"]').waitFor({ state: "attached" });
    await nurse.getByLabel("Имя пациента").fill("Динара Тестова, VE-00001");
    expect(await nurse.getByLabel("Имя пациента").inputValue()).toBe("Динара Тестова");
    expect(await nurse.getByLabel("Номер пациента").inputValue()).toBe("VE-00001");
    await nurse.getByLabel("Симптомы").fill("ИИН 010203500123");
    await nurse.getByLabel(/Пациент согласен/).check();
    await button(nurse, "Продолжить к снимку").click();
    await nurse.getByText("похожи на ИИН").waitFor();
  });

  it("in the comparison mode the doctor answers first, then the AI's answer opens", async () => {
    await owner.reload();
    await menu(owner, "clinic");
    await owner.getByRole("switch", { name: "Режим сравнения" }).click();
    await owner.locator('[role="switch"][aria-checked="true"]').waitFor();
    await owner.locator('[role="switch"]').scrollIntoViewIfNeeded();
    await picture(owner, "Пилот 1 — режим сравнения включён");

    veya.ai.answers = [response({ glaucoma: ["positive", 0.86] })];
    await screen(doctor, "Сравнение Тестов");
    await doctor.getByText("Страницу можно закрыть").waitFor();
    await veya.work();
    await doctor.getByText("Ответ скрыт").waitFor();
    await doctor.waitForFunction(() => { const photo = document.querySelector<HTMLImageElement>(".sheet-photo img"); return Boolean(photo?.complete && photo.naturalWidth > 520); }); // in full, not the small preview
    const told = async (page: Page) => /86|признаки глаукомы|Высокий риск/i.test(await page.locator("main").innerText());
    expect(await told(doctor)).toBe(false);
    await picture(doctor, "Пилот 2 — врач отвечает первым");

    await menu(owner, "history");
    await row(owner, "Сравнение Тестов").filter({ hasText: "Ответ скрыт" }).click();
    await owner.getByText("Запишите своё заключение").waitFor();
    expect(await button(owner, "Экспорт PDF-отчёта").count()).toBe(0);
    await button(owner, "Закрыть").click();

    const choose = (question: string, answer: string) => doctor.locator(".review").getByRole("radiogroup", { name: question }).getByRole("radio", { name: answer, exact: true }).click();
    for (const [question, answer] of [["На основании", "Снимка"], ["Снимок пригоден?", "Да"], ["Диабетическая ретинопатия", "Нет"], ["Глаукома", "Да"], ["Катаракта", "Нет"]]) await choose(question, answer);
    await button(doctor, "Сохранить заключение").click();
    await doctor.getByText("Выявлены признаки глаукомы").first().waitFor();
    await picture(doctor, "Пилот 3 — ответ ИИ открылся");
    await menu(owner, "clinic");
    await owner.getByRole("switch", { name: "Режим сравнения" }).click();
    await owner.locator('[role="switch"][aria-checked="false"]').waitFor();
  });

  it("the page opens without a connection, and what was made then is sent later", async () => {
    const nurse = await open(nursePhone);
    await nurse.waitForFunction(() => navigator.serviceWorker.ready.then(() => Boolean(navigator.serviceWorker.controller)));
    await nurse.close();
    await nursePhone.setOffline(true);
    const again = await open(nursePhone);
    await again.getByText("Нет связи. Новые скрининги").waitFor();
    expect(await again.evaluate(() => [...document.images].every((image) => image.complete && image.naturalWidth > 0))).toBe(true);
    await picture(again, "Защита 1 — страница открылась без интернета");
    await screen(again, "Из Аула");
    await again.getByText("Скрининг сохранён на этом устройстве").waitFor();
    await again.close(); // and the phone is switched off
    await nursePhone.setOffline(false);
    const online = await open(nursePhone);
    await menu(online, "history");
    await row(online, "Из Аула").filter({ hasText: "Анализируется" }).waitFor();
    await veya.work();
    await row(online, "Из Аула").filter({ hasText: "Норма" }).waitFor();
  });

  it("the doctor switches on the code and signs in with it", async () => {
    await doctor.reload();
    await menu(doctor, "profile");
    await button(doctor, "Включить").click();
    const panel = doctor.locator(".sign-in-code");
    await panel.getByLabel("Текущий пароль").fill(PASSWORD);
    await button(doctor, "Дальше").click();
    await panel.getByRole("img", { name: "QR-код для приложения" }).waitFor();
    await panel.scrollIntoViewIfNeeded();
    const secret = (await panel.locator("code").innerText()).replaceAll(" ", "");
    const code = (shift: number) => codeAt(fromBase32(secret), Math.floor(Date.now() / 30_000) + shift);
    await picture(doctor, "Защита 2 — вход с кодом, QR");
    await panel.getByLabel("6 цифр из приложения").fill(code(-1));
    await button(doctor, "Включить").click();
    await panel.getByText("Сохраните запасные коды").waitFor();
    expect(await panel.locator(".spare-codes li").count()).toBe(8);
    await picture(doctor, "Защита 3 — запасные коды");
    await button(doctor, "Я сохранил").click();

    await button(doctor, "Выйти").click();
    await doctor.getByLabel("Email").fill("doctor@zharyq.kz");
    await doctor.getByLabel("Пароль").fill(PASSWORD);
    await button(doctor, "Войти").click();
    await doctor.getByLabel("Код из приложения или запасной").fill("000000");
    await button(doctor, "Войти").click();
    await doctor.getByText("Код не подошёл").waitFor();
    await picture(doctor, "Защита 4 — после пароля нужен код");
    await doctor.getByLabel("Код из приложения или запасной").fill(code(0));
    await button(doctor, "Войти").click();
    await doctor.getByRole("heading", { name: "Скрининг сетчатки прямо на приёме" }).waitFor();
  });

  it("the owner sets how long screenings are kept, removes a patient and gives the clinic away", async () => {
    await owner.reload();
    await menu(owner, "clinic");
    await owner.getByLabel("Сколько хранить скрининги").selectOption("5");
    await owner.getByText("Изменён срок хранения").first().waitFor();
    await menu(owner, "history");
    await row(owner, "Из Аула").click();
    await button(owner, "Удалить пациента").click();
    await owner.getByText("Пациент удалён").waitFor();
    await row(owner, "Из Аула").waitFor({ state: "detached" });
    await menu(owner, "clinic");
    const line = owner.locator(".clinic-row").filter({ hasText: "doctor@zharyq.kz" });
    await line.getByText(", вход с кодом").waitFor();
    await line.getByLabel("Роль").selectOption("admin");
    await line.getByRole("button", { name: "Сделать владельцем" }).click();
    await line.getByLabel("Текущий пароль").fill(PASSWORD);
    await line.scrollIntoViewIfNeeded();
    await picture(owner, "Защита 5 — новый владелец клиники");
    await line.getByRole("button", { name: "Сделать владельцем" }).last().click();
    await owner.getByText("У клиники новый владелец").waitFor();
    await owner.getByLabel("Сколько хранить скрининги").scrollIntoViewIfNeeded();
    await picture(owner, "Защита 6 — срок хранения");
    const { rows } = await veya.database.owner.query("SELECT u.email, m.role FROM veya.memberships m JOIN veya.users u ON u.id = m.user_id WHERE m.role IN ('owner', 'admin') ORDER BY 1");
    expect(rows).toEqual([{ email: "doctor@zharyq.kz", role: "owner" }, { email: "owner@zharyq.kz", role: "admin" }]);
  });

  it("another clinic sees nothing of it, also with the exact addresses", async () => {
    const stranger = await open(await device("desk"));
    await button(stranger, "Зарегистрировать клинику").click();
    for (const [label, value] of [["Клиника или больница", "Чужая клиника"], ["Ваше имя", "Чужой"], ["Email", "owner@other.kz"], ["Пароль", PASSWORD], ["Код регистрации", "secret-code"]]) await stranger.getByLabel(label).fill(value);
    await button(stranger, "Зарегистрировать клинику").click();
    await menu(stranger, "history");
    await stranger.getByText("Скринингов пока нет").waitFor();
    const { rows: [target] } = await veya.database.owner.query("SELECT s.id AS screening, i.id AS image, s.created_by AS member FROM veya.screenings s JOIN veya.screening_images i ON i.screening_id = s.id LIMIT 1");
    const statuses = await stranger.evaluate(async ({ screening, image, member }) => {
      const ask = async (method: string, address: string, body?: string) => (await fetch(`/api${address}`, { method, headers: { "X-Veya": "1", "Content-Type": "application/json" }, body })).status;
      return [await ask("GET", `/screenings/${screening}`), await ask("GET", `/images/${image}`), await ask("DELETE", `/screenings/${screening}`), await ask("POST", `/screenings/${screening}/analyse`), await ask("PATCH", `/clinic/members/${member}`, '{"active":false}'), await ask("POST", `/clinic/members/${member}/password-reset`)];
    }, target);
    expect(statuses).toEqual([404, 404, 404, 404, 404, 404]);
  });

  it("the owner sees the staff, the usage and the log, and switches off an access", async () => {
    await owner.reload();
    await menu(owner, "clinic");
    await owner.getByText("Айгуль Нурланова").first().waitFor();
    await picture(owner, "Бэкенд 5 — клиника, сотрудники, журнал");
    await owner.locator(".clinic-row").filter({ hasText: "nurse@zharyq.kz" }).getByRole("button", { name: "Отключить" }).click();
    await owner.getByText("доступ отключён").first().waitFor();
    const nurse = nursePhone.pages()[0];
    await menu(nurse, "history");
    await nurse.getByRole("heading", { name: "Вход в VEYA" }).waitFor(); // signed out at once
  });

  it("the old history of a browser moves into the account", async () => {
    const context = await device("desk");
    const page = await open(context);
    await page.evaluate((result) => {
      localStorage.setItem("veya_mock_users", JSON.stringify([{ id: "old", name: "Старый профиль", email: "a@b.c", password: "x", hospital: "H" }]));
      localStorage.setItem("veya_scan_history_old", JSON.stringify([{ recordId: "local-1", name: "Из браузера", id: "VE-77", date: "", time: "", scannedAt: "2026-12-10T08:00:00.000Z", risk: "Normal", score: "", eye: "OS", initials: "", thumb: "fundus-coral", source: "live", result }]));
    }, response().result);
    await page.getByLabel("Email").fill("owner@zharyq.kz");
    await page.getByLabel("Пароль").fill(PASSWORD);
    await button(page, "Войти").click();
    await menu(page, "settings");
    await page.getByText("Старая история этого браузера: Старый профиль").waitFor();
    await button(page, "Перенести").click();
    await page.getByText("Перенесено: 1").waitFor();
    await menu(page, "history");
    await row(page, "Из браузера").waitFor();
    expect(await page.evaluate(() => localStorage.getItem("veya_scan_history_old"))).toBe("[]");
  });

  it("the demo is a separate mode, opened on purpose", async () => {
    const page = await open(await device("desk"));
    await button(page, "Открыть демо").click();
    await row(page, "Aigerim Sadykova").waitFor();
    await page.locator(".user-chip .tag--demo").waitFor();
  });
});
