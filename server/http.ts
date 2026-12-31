import type { NextFunction, Request, Response } from "express";
import { z } from "zod";

export class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, readonly fields?: string[]) { super(code); }
}

export function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const own = result.error.issues.map((issue) => issue.message).find((message) => /^[a-z]+_[a-z_]+$/.test(message)); // our codes, not zod's sentences
  throw new HttpError(400, own ?? "invalid_input", [...new Set(result.error.issues.map((issue) => issue.path.join(".")))]);
}

/** An IIN has 12 digits. It is not needed for a screening, so it is refused wherever a person can type. */
const HAS_IIN = /(?<!\d)\d{12}(?!\d)/;
export const looksLikeIin = (value: string) => HAS_IIN.test(value);
export const text = (max: number) => z.string().trim().min(1).max(max).refine((value) => !looksLikeIin(value), "iin_not_allowed");
export const optionalText = (max: number) => z.string().trim().max(max).refine((value) => !looksLikeIin(value), "iin_not_allowed");

export const route = (handler: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => { handler(req, res).catch(next); };

export const SECURITY_HEADERS: Record<string, string> = {
  // https: in connect-src: the demo mode sends its photos straight to the AI server
  "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self' data: blob: https:; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  "Referrer-Policy": "same-origin",
  "Strict-Transport-Security": "max-age=31536000",
  "X-Content-Type-Options": "nosniff",
};
