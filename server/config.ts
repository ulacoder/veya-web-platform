import { createApp } from "./app.js";
import { createPool } from "./db.js";

export function appFromEnvironment() {
  const { DATABASE_URL, SIGNUP_CODE, AI_URL, COOKIE_SECURE, TRUST_PROXY, VERCEL } = process.env;
  return createApp({
    pool: DATABASE_URL ? createPool(DATABASE_URL) : null,
    signupCode: SIGNUP_CODE,
    aiUrl: AI_URL,
    secureCookies: COOKIE_SECURE !== "false",
    trustProxy: Boolean(VERCEL) || TRUST_PROXY === "true",
  });
}
