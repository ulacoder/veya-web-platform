// Who works with the app: a member of a clinic, or someone who looks at the demo.
import { createContext, useContext } from "react";
import { api, ApiError } from "@/lib/api";
import { activeProfile, ACTIVE_PROFILE_KEY, AUTH_USERS_KEY, readProfiles, type Profile } from "@/lib/profiles";
import { writeSetting } from "@/lib/storage";

export type Role = "owner" | "admin" | "doctor" | "nurse";
type Person = { id: string; name: string; hospital: string; email: string };
export type ClinicSession = Person & { mode: "clinic"; clinicId: string; role: Role; clinics: { id: string; name: string; role: Role }[]; realPatients: boolean };
/** Everything stays in this browser, and the photos go straight to the public AI server. */
export type DemoSession = Person & { mode: "demo" };
export type Session = ClinicSession | DemoSession;

export type SessionAnswer = { user: { id: string; name: string; email: string }; clinic: { id: string; name: string }; role: Role; clinics: ClinicSession["clinics"]; realPatients: boolean };
export const toSession = ({ user, clinic, role, clinics, realPatients }: SessionAnswer): ClinicSession =>
  ({ mode: "clinic", id: user.id, name: user.name, email: user.email, hospital: clinic.name, clinicId: clinic.id, role, clinics, realPatients });

export const demoSession = (): DemoSession | null => { const profile = activeProfile(); return profile && { mode: "demo", id: profile.id, name: profile.name, hospital: profile.hospital, email: profile.email }; };

const DEMO: Profile = { id: "demo", name: "Dr. Demo", hospital: "Veya Demo", email: "", password: "" };

export function openDemo(profile = DEMO): DemoSession {
  if (!readProfiles().some(({ id }) => id === profile.id)) writeSetting(AUTH_USERS_KEY, JSON.stringify([...readProfiles(), profile]));
  writeSetting(ACTIVE_PROFILE_KEY, profile.id);
  return { mode: "demo", id: profile.id, name: profile.name, hospital: profile.hospital, email: profile.email };
}

export async function readSession(): Promise<ClinicSession | null> {
  try { return toSession(await api<SessionAnswer>("GET", "/session")); }
  catch (error) { if (error instanceof ApiError) return null; throw error; }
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
