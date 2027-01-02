// Who works with the app: a member of a clinic, or someone who looks at the demo.
import { createContext, useContext } from "react";
import { api, isTemporary } from "@/lib/api";
import { activeProfile, ACTIVE_PROFILE_KEY, AUTH_USERS_KEY, readProfiles, type Profile } from "@/lib/profiles";
import { readSetting, writeSetting } from "@/lib/storage";

export type Role = "owner" | "admin" | "doctor" | "nurse";
type Person = { id: string; name: string; hospital: string; email: string };
export type ClinicSession = Person & { mode: "clinic"; clinicId: string; role: Role; clinics: { id: string; name: string; role: Role }[]; code: "on" | "off" | "unavailable"; realPatients: boolean };
/** Everything stays in this browser, and the photos go straight to the public AI server. */
export type DemoSession = Person & { mode: "demo" };
export type Session = ClinicSession | DemoSession;

export type SessionAnswer = { user: { id: string; name: string; email: string }; clinic: { id: string; name: string }; role: Role; clinics: ClinicSession["clinics"]; code: ClinicSession["code"]; realPatients: boolean };
export const toSession = ({ user, clinic, role, clinics, code, realPatients }: SessionAnswer): ClinicSession =>
  ({ mode: "clinic", id: user.id, name: user.name, email: user.email, hospital: clinic.name, clinicId: clinic.id, role, clinics, code, realPatients });

export const demoSession = (): DemoSession | null => { const profile = activeProfile(); return profile && { mode: "demo", id: profile.id, name: profile.name, hospital: profile.hospital, email: profile.email }; };

const DEMO: Profile = { id: "demo", name: "Dr. Demo", hospital: "Veya Demo", email: "", password: "" };

export function openDemo(profile = DEMO): DemoSession {
  if (!readProfiles().some(({ id }) => id === profile.id)) writeSetting(AUTH_USERS_KEY, JSON.stringify([...readProfiles(), profile]));
  writeSetting(ACTIVE_PROFILE_KEY, profile.id);
  return { mode: "demo", id: profile.id, name: profile.name, hospital: profile.hospital, email: profile.email };
}

const LAST_SESSION_KEY = "veya_last_session";
const KEEP_MS = 7 * 86_400_000; // as long as the sign-in itself lasts

/** Who worked here last: a name and a role, no key to anything. With it the page opens without a connection, takes
 *  screenings and sends them later. The server still checks the sign-in before it accepts them. */
export function rememberSession(session: Session | null) {
  writeSetting(LAST_SESSION_KEY, session?.mode === "clinic" ? JSON.stringify({ at: Date.now(), session }) : null);
}
function lastSession(): ClinicSession | null {
  try { const { at, session } = JSON.parse(readSetting(LAST_SESSION_KEY) ?? "{}"); return Date.now() - at < KEEP_MS ? session : null; } catch { return null; }
}

export async function readSession(): Promise<ClinicSession | null> {
  try {
    const session = toSession(await api<SessionAnswer>("GET", "/session"));
    rememberSession(session);
    return session;
  } catch (error) {
    if (isTemporary(error)) return lastSession();
    rememberSession(null);
    return null;
  }
}

export const isAdmin = (session: Session) => session.mode === "clinic" && (session.role === "owner" || session.role === "admin");
export const isMedic = (session: Session) => session.mode === "clinic" && session.role !== "nurse";

type Value = { session: Session; change: (session: Session) => void; leave: () => void };
export const SessionContext = createContext<Value | null>(null);
export function useSession(): Value {
  const value = useContext(SessionContext);
  if (!value) throw new Error("no session");
  return value;
}
/** Where only a clinic's screens are shown. */
export function useClinic(): ClinicSession {
  const { session } = useSession();
  if (session.mode !== "clinic") throw new Error("not in a clinic");
  return session;
}
