import { ApiError } from "@/lib/api";
import type { T } from "@/lib/i18n";

/** What to tell a person about a failed request. */
export function errorText(error: unknown, t: T): string {
  if (!(error instanceof ApiError)) return t("authServerDown");
  const key = `err_${error.code}`;
  return t(key) === key ? t(error.status >= 502 ? "authServerDown" : "err_other") : t(key);
}
