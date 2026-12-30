// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { response } from "./fixtures";

vi.mock("@/lib/image", async (original) => ({
  ...(await original<typeof import("@/lib/image")>()),
  inspectImage: async () => ({ preview: "data:image/jpeg;base64,AA==", width: 1000, height: 1000, issues: [] }),
  shrinkForUpload: async (file: File) => file,
}));
import Home from "@/pages/Home";

const KEY = "veya_scan_history_doc";
let root: Root;
let answer: (body: unknown) => void;
const page = () => document.body.textContent ?? "";
const settle = () => act(async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0)); });
const button = (text: string) => [...document.querySelectorAll("button")].filter((b) => !b.closest("[hidden]") && b.textContent?.includes(text)).at(-1)!;
const click = async (text: string) => { act(() => button(text).click()); await settle(); };
const type = (input: HTMLInputElement, value: string) => act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
const saved = () => JSON.parse(localStorage.getItem(KEY) || "[]");
const reply = async (body: unknown) => { await act(async () => answer(body)); await settle(); };

async function choosePhoto() {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], "eye.jpg", { type: "image/jpeg" })] });
  act(() => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await settle();
}
async function startAnalysis() {
  await click("Start new screening");
  type(document.querySelector<HTMLInputElement>('input[placeholder="Aigerim Sadykova"]')!, "Asel Test");
  await click("Continue");
  await choosePhoto();
  await click("Run AI screening");
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("scrollTo", () => undefined);
  vi.stubGlobal("confirm", () => true);
  window.history.replaceState(null, "");
  vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => init.method !== "POST" ? Promise.resolve(new Response("{}")) : new Promise((resolve, reject) => {
    answer = (body) => resolve(new Response(JSON.stringify(body), { status: 200 }));
    init.signal?.addEventListener("abort", () => reject(new DOMException("stop", "AbortError")));
  })));
  URL.createObjectURL = () => "blob:x";
  URL.revokeObjectURL = () => undefined;
  localStorage.clear();
  localStorage.setItem("veya_mock_users", JSON.stringify([{ id: "doc", name: "Dr Test", email: "a@b.c", password: "x", hospital: "Clinic" }]));
  localStorage.setItem("veya_active_profile", "doc");
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById("root")!);
  act(() => root.render(<Home />));
  await settle();
});
afterEach(() => { act(() => root.unmount()); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("a running analysis", () => {
  it("goes on while another screen is open and shows its result afterwards", async () => {
    await startAnalysis();
    await click("History");
    await reply(response());
    expect(saved()).toHaveLength(1);
    await click("Analysis");
    expect(page()).toContain("No signs of disease found");
    expect(page()).toContain("Asel Test");
  });
  it("is not thrown away by “Start new screening”", async () => {
    await startAnalysis();
    await click("Main");
    await click("Start new screening");
    expect(button("Analyzing").disabled).toBe(true);
    await reply(response());
    expect(saved()[0].name).toBe("Asel Test");
  });
  it("is saved for the doctor who started it", async () => {
    await startAnalysis();
    localStorage.setItem("veya_active_profile", "other"); // another tab signed in as someone else
    await reply(response());
    expect(saved()).toHaveLength(1);
    expect(localStorage.getItem("veya_scan_history_other")).toBeNull();
  });
});

describe("moving between the steps and screens", () => {
  const current = () => document.querySelector(".stepper .is-current")?.textContent;
  const title = () => [...document.querySelectorAll("h1")].find((h) => !h.closest("[hidden]"))?.textContent;
  const back = async () => { act(() => window.history.back()); await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); }); };

  it("continues to the photo and never to the settings, also after a double tap", async () => {
    const openPicker = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => undefined);
    await click("Start new screening");
    act(() => button("Continue").click());
    act(() => button("Upload image").click()); // the second tap of the same double tap
    expect(openPicker).not.toHaveBeenCalled();
    expect(current()).toContain("Image");
    expect(title()).toBe("New screening");
  });
  it("a double tap on “Review image” does not start the analysis", async () => {
    await click("Start new screening");
    await click("Continue");
    await choosePhoto();
    await click("Back to capture");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 520)); });
    act(() => button("Review image").click());
    act(() => button("Run AI screening").click());
    await settle();
    expect(current()).toContain("Review");
    expect(button("Run AI screening").disabled).toBe(false);
  });
  it("the arrow goes one step back and keeps the patient", async () => {
    await click("Start new screening");
    type(document.querySelector<HTMLInputElement>('input[placeholder="Aigerim Sadykova"]')!, "Asel Test");
    await click("Continue");
    act(() => document.querySelector<HTMLButtonElement>('.flow-head [aria-label="Back"]')!.click());
    expect(document.querySelector<HTMLInputElement>('input[placeholder="Aigerim Sadykova"]')!.value).toBe("Asel Test");
  });
  it("the browser's back button returns to the running analysis", async () => {
    await startAnalysis();
    await click("History");
    expect(title()).toBe("History");
    await back();
    expect(title()).toBe("New screening");
    expect(button("Analyzing").disabled).toBe(true);
    await reply(response());
    expect(saved()).toHaveLength(1);
  });
  it("the browser's back button closes a patient card and stays on the screen", async () => {
    await click("History");
    act(() => document.querySelector<HTMLButtonElement>(".patient-row")!.click());
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await back();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(title()).toBe("History");
  });
});

it("“Start new screening” after a finished one opens an empty form", async () => {
  await startAnalysis();
  await reply(response());
  await click("Main");
  await click("Start new screening");
  expect(document.querySelector<HTMLInputElement>('input[placeholder="Aigerim Sadykova"]')!.value).toBe("");
});

it("the second eye keeps the patient and the number", async () => {
  await startAnalysis();
  await reply(response());
  await click("Screen the right eye");
  await choosePhoto();
  await click("Run AI screening");
  await reply(response({ glaucoma: ["positive", 0.8] }));
  const [second, first] = saved();
  expect([first.eye, second.eye]).toEqual(["OS", "OD"]);
  expect([second.name, second.id]).toEqual([first.name, first.id]);
  expect(second.recordId).not.toBe(first.recordId);
});

it("an unreadable photo asks for a new one and keeps the patient", async () => {
  await startAnalysis();
  await reply(response({ quality: { ok: false, reason: "not_retina" } }));
  expect(page()).toContain("This does not look like a photo of the retina.");
  expect(page()).not.toContain("No signs of disease found");
  expect(saved()).toHaveLength(0);
  expect(button("Retake the photo")).toBeDefined();
  await choosePhoto();
  await click("Run AI screening");
  await reply(response());
  expect(saved()[0].name).toBe("Asel Test");
});

it("a screening that does not fit is announced, and saved once there is room", async () => {
  await startAnalysis();
  const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
  await reply(response());
  expect(page()).toContain("this screening is NOT saved");
  expect(page()).toContain("No signs of disease found"); // the result is still on the screen
  set.mockRestore();
  act(() => { window.dispatchEvent(new Event("veya-history-updated")); });
  expect(saved()).toHaveLength(1);
  expect(page()).not.toContain("this screening is NOT saved");
});
