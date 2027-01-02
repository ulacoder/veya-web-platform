// Demo accounts: profiles are kept in this browser only.

export const AUTH_USERS_KEY = "veya_mock_users";
export const ACTIVE_PROFILE_KEY = "veya_active_profile";

export type Profile = { id: string; name: string; email: string; password: string; hospital: string };

export function readProfiles(): Profile[] { try { const value = JSON.parse(localStorage.getItem(AUTH_USERS_KEY) || "[]"); return Array.isArray(value) ? value : []; } catch { return []; } }

export function activeProfile(): Profile | null { const id = localStorage.getItem(ACTIVE_PROFILE_KEY); return readProfiles().find((profile) => profile.id === id) || null; }

export function profileInitials(name: string) { return name.trim().split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join("") || "DR"; }

export async function hashPassword(password: string) {
  try {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`veya:${password}`));
    return `sha256:${Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  } catch {
    return password;
  }
}
