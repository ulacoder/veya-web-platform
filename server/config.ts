import { z } from "zod";
import { createPool } from "./db.js";
import { diskStore, s3Store, type ImageStore } from "./images.js";
import { noMail, type Mailer } from "./mail.js";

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
  VERCEL: z.string().optional(),
});

export type Config = {
  pool: ReturnType<typeof createPool> | null;
  images: ImageStore | null;
  mailer: Mailer;
  signup: "code" | "open" | "closed";
  signupCode?: string;
  aiUrl: string;
  aiParallel: number;
  /** false: the data leaves Kazakhstan or nobody confirmed that it stays, so only invented patients may be entered. */
  realPatients: boolean;
  secureCookies: boolean;
  trustProxy: boolean;
};

export function readConfig(environment = process.env): Config {
  const env = settings.parse(Object.fromEntries(Object.entries(environment).filter(([, value]) => value !== "")));
  const onVercel = Boolean(env.VERCEL);
  const { S3_ENDPOINT: endpoint, S3_REGION: region, S3_BUCKET: bucket, S3_ACCESS_KEY_ID: accessKeyId, S3_SECRET_ACCESS_KEY: secretAccessKey } = env;
  const s3 = endpoint && bucket && accessKeyId && secretAccessKey ? s3Store({ endpoint, region, bucket, accessKeyId, secretAccessKey }) : null;
  return {
    pool: env.DATABASE_URL ? createPool(env.DATABASE_URL, onVercel ? 2 : 10) : null,
    images: s3 ?? (onVercel ? null : diskStore(env.IMAGES_DIR)), // Vercel has no lasting disk
    mailer: noMail,
    signup: env.SIGNUP === "code" && !env.SIGNUP_CODE ? "closed" : env.SIGNUP,
    signupCode: env.SIGNUP_CODE,
    aiUrl: env.AI_URL,
    aiParallel: env.AI_PARALLEL,
    realPatients: env.DATA_IN_KAZAKHSTAN === "yes" && !onVercel && !/\.onrender\.com$/.test(new URL(env.AI_URL).hostname),
    secureCookies: env.COOKIE_SECURE === "true",
    trustProxy: onVercel || env.TRUST_PROXY === "true",
  };
}
