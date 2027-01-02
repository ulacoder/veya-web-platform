// The address of the AI server.
import type { Language } from "@/lib/i18n";

export const DEFAULT_INFERENCE_ENDPOINT = import.meta.env.VITE_INFERENCE_API_URL || "https://veya-inference.onrender.com/predict";

const ENDPOINT_STORAGE_KEY = "veya_api_endpoint";
const ENDPOINT_VERSION_KEY = "veya_api_endpoint_version";
const ENDPOINT_VERSION = "2"; // bump to move every device back to DEFAULT_INFERENCE_ENDPOINT

export const isUsableEndpoint = (url: string) => /^https:\/\//i.test(url) && !/^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)([:/]|$)/i.test(url);

export function readInferenceEndpoint() {
  try {
    if (localStorage.getItem(ENDPOINT_VERSION_KEY) !== ENDPOINT_VERSION) {
      // One-time migration: drop endpoints saved by older builds (localhost, temporary tunnels, old hosts).
      localStorage.removeItem(ENDPOINT_STORAGE_KEY);
      localStorage.setItem(ENDPOINT_VERSION_KEY, ENDPOINT_VERSION);
    }
    const stored = (localStorage.getItem(ENDPOINT_STORAGE_KEY) || "").trim();
    return isUsableEndpoint(stored) ? stored : DEFAULT_INFERENCE_ENDPOINT;
  } catch {
    return DEFAULT_INFERENCE_ENDPOINT;
  }
}

export function saveInferenceEndpoint(value: string) {
  const url = value.trim();
  try {
    if (!url || url === DEFAULT_INFERENCE_ENDPOINT || !isUsableEndpoint(url)) localStorage.removeItem(ENDPOINT_STORAGE_KEY);
    else localStorage.setItem(ENDPOINT_STORAGE_KEY, url);
  } catch { /* storage unavailable: keep using the default */ }
  return url && isUsableEndpoint(url) ? url : DEFAULT_INFERENCE_ENDPOINT;
}

// The API writes the explanation and recommendations in the language it is asked for.
export function withLanguage(endpoint: string, language: Language) {
  try {
    const url = new URL(endpoint);
    if (!url.searchParams.has("lang")) url.searchParams.set("lang", language);
    return url.toString();
  } catch {
    return endpoint;
  }
}
