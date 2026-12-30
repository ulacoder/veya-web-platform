import path from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { preview, type PreviewServer } from "vite";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { response } from "../fixtures";

// The smallest and the largest visible areas of common phones, with and without the browser's own bars.
const PHONES = [[320, 568], [360, 560], [360, 640], [375, 553], [390, 664], [390, 844], [412, 740], [430, 739]];
const PHOTO = path.resolve(import.meta.dirname, "../../client/public/brand/icon-512.png");
const ANSWER_MS = 1500;

let server: PreviewServer;
let browser: Browser;
let page: Page;

beforeAll(async () => {
  server = await preview({ configFile: path.resolve(import.meta.dirname, "../../vite.config.ts"), preview: { port: 4199 } });
  browser = await chromium.launch({ channel: "chrome" });
});
afterAll(async () => { await browser?.close(); await server?.close(); });
afterEach(() => page.context().close());

async function open([width, height]: number[]) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true });
  await context.addInitScript(() => {
    if (localStorage.getItem("veya_active_profile")) return;
    localStorage.setItem("veya_mock_users", JSON.stringify([{ id: "doc", name: "Dr Test", email: "a@b.c", password: "x", hospital: "Clinic" }]));
    localStorage.setItem("veya_active_profile", "doc");
  });
  const headers = { "access-control-allow-origin": "*" };
  await context.route("**/health", (route) => route.fulfill({ headers, json: {} }));
  await context.route("**/predict*", async (route) => { await new Promise((done) => setTimeout(done, ANSWER_MS)); await route.fulfill({ headers, json: response() }).catch(() => undefined); });
  page = await context.newPage();
  await page.goto("http://localhost:4199/");
  await page.locator(".tabbar [data-nav=analysis]").tap();
}
const mainButton = () => page.locator(".flow-actions .btn--primary:visible");
const step = () => page.locator(".stepper .is-current:visible").innerText();
async function toReview() {
  await mainButton().tap();
  await page.locator('input[type="file"]').setInputFiles(PHOTO);
  await page.locator(".preview").waitFor();
}

/** Scrolls the step from top to bottom and counts the places where the menu covers a part of the main button. */
const covered = () => page.evaluate(() => {
  const button = [...document.querySelectorAll<HTMLElement>(".flow-actions .btn--primary")].find((item) => item.offsetParent)!;
  const menu = document.querySelector(".tabbar")!;
  let places = 0;
  for (let y = 0; y <= document.documentElement.scrollHeight - innerHeight; y += 4) {
    scrollTo(0, y);
    const box = button.getBoundingClientRect();
    if (box.bottom > menu.getBoundingClientRect().top - 12) places++;
  }
  scrollTo(0, 0);
  return places;
});

it.each(PHONES)("on %i×%i the bottom menu never covers the main button", async (...phone) => {
  await open(phone);
  expect(await covered(), "patient").toBe(0);
  await toReview();
  expect(await covered(), "review").toBe(0);
  await page.locator(".flow-actions .btn--ghost:visible").tap();
  expect(await covered(), "photo").toBe(0);
});

it("the analysis survives a visit to the history", async () => {
  await open([390, 664]);
  await toReview();
  await mainButton().tap();
  await page.locator(".tabbar [data-nav=history]").tap();
  await page.locator(".tabbar [data-nav=analysis]").tap();
  expect(await step()).toContain("Review");
  await expect.poll(step, { timeout: ANSWER_MS + 5000 }).toContain("Result");
});
