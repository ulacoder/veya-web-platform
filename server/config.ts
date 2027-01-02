import { z } from "zod";
import { createPool } from "./db.js";
import { diskStore, s3Store, type ImageStore } from "./images.js";
import { noMail, smtpMailer, type Mailer } from "./mail.js";
import { createVault, sealedStore, type Vault } from "./vault.js";
import type { AlertSettings } from "./watch.js";

const settings = z.object({
  DATABASE_URL: z.string().optional(),
  SIGNUP: z.enum(["code", "open", "closed"]).default("code"),
  SIGNUP_CODE: z.string().optional(),
  AI_URL: z.url().default("https://veya-inference.onrender.com"),
  AI_PARALLEL: z.coerce.number().int().min(1).default(1),
  DATA_IN_KAZAKHSTAN: z.enum(["yes", "no"]).default("no"),
  COOKIE_SECURE: z.enum(["true", "false"]).default("true"),
  TRUST_PROXY: z.enum(["true", "false"]).default("false"),
  IMAGES_DIR: z.string().default("./data/images"),
  S3_ENDPOINT: z.url().optional(),
  S3_REGION: z.string().default("us-east-1"),
  S3_BUCKET: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  DATA_KEY: z.string().optional(),
  SITE_URL: z.url().default("http://localhost:3000"),
  SMTP_URL: z.url().optional(),
  MAIL_FROM: z.string().optional(),
  ALERT_EMAIL: z.email().optional(),
  ALERT_TELEGRAM_TOKEN: z.string().optional(),
  ALERT_TELEGRAM_CHAT: z.string().optional(),
  WATCH_BACKUPS: z.enum(["yes", "no"]).default("no"),
  VERCEL: z.string().optional(),
});

export type Config = {
  pool: ReturnType<typeof createPool> | null;
  images: ImageStore | null;
  /** The folder with the photos, if they are on this machine: its free space is watched. */
  imagesDir: string | null;
  /** Without a key the photos are not encrypted and the sign-in with a code is not offered. */
  vault: Vault | null;
  mailer: Mailer;
  signup: "code" | "open" | "closed";
  signupCode?: string;
  aiUrl: string;
  aiParallel: number;
  /** false: the data leaves Kazakhstan or nobody confirmed that it stays, so only invented patients may be entered. */
  realPatients: boolean;
  secureCookies: boolean;
  trustProxy: boolean;
  alerts: AlertSettings;
  watchBackups: boolean;
};

export function readConfig(environment = process.env): Config {
  const env = settings.parse(Object.fromEntries(Object.entries(environment).filter(([, value]) => value !== "")));
  const onVercel = Boolean(env.VERCEL);
  const { S3_ENDPOINT: endpoint, S3_REGION: region, S3_BUCKET: bucket, S3_ACCESS_KEY_ID: accessKeyId, S3_SECRET_ACCESS_KEY: secretAccessKey } = env;
  if (env.DATA_IN_KAZAKHSTAN === "yes" && !env.DATA_KEY) throw new Error("Photos of real patients must be encrypted: set DATA_KEY (openssl rand -hex 32).");
  const site = env.SITE_URL.replace(/\/$/, "");
  const vault = env.DATA_KEY ? createVault(env.DATA_KEY) : null;
  const s3 = endpoint && bucket && accessKeyId && secretAccessKey ? s3Store({ endpoint, region, bucket, accessKeyId, secretAccessKey }) : null;
  const store = s3 ?? (onVercel ? null : diskStore(env.IMAGES_DIR)); // Vercel has no lasting disk
  return {
    pool: env.DATABASE_URL ? createPool(env.DATABASE_URL, onVercel ? 2 : 10) : null,
    images: store && vault ? sealedStore(store, vault) : store,
    imagesDir: s3 || onVercel ? null : env.IMAGES_DIR,
    vault,
    mailer: env.SMTP_URL ? smtpMailer({ url: env.SMTP_URL, from: env.MAIL_FROM ?? "Veya <no-reply@localhost>", site }) : noMail,
    signup: env.SIGNUP === "code" && !env.SIGNUP_CODE ? "closed" : env.SIGNUP,
    signupCode: env.SIGNUP_CODE,
    aiUrl: env.AI_URL,
    aiParallel: env.AI_PARALLEL,
    realPatients: env.DATA_IN_KAZAKHSTAN === "yes" && !onVercel && !/\.onrender\.com$/.test(new URL(env.AI_URL).hostname),
    secureCookies: env.COOKIE_SECURE === "true",
    trustProxy: onVercel || env.TRUST_PROXY === "true",
    alerts: { site, email: env.ALERT_EMAIL, telegram: env.ALERT_TELEGRAM_TOKEN && env.ALERT_TELEGRAM_CHAT ? { token: env.ALERT_TELEGRAM_TOKEN, chat: env.ALERT_TELEGRAM_CHAT } : undefined },
    watchBackups: env.WATCH_BACKUPS === "yes",
  };
}
