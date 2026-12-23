import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { SECURITY_HEADERS } from "../server/app";

it("Vercel and our own server send the same security headers", () => {
  const config = JSON.parse(readFileSync("vercel.json", "utf8")) as { headers: { headers: { key: string; value: string }[] }[] };
  expect(Object.fromEntries(config.headers[0].headers.map(({ key, value }) => [key, value]))).toEqual(SECURITY_HEADERS);
});
