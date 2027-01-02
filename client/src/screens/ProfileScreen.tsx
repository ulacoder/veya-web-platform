import { useEffect, useState, type FormEvent } from "react";
import { Building2, LogOut } from "lucide-react";
import { toast } from "sonner";
import { Field } from "@/components/Field";
import { SignInCode } from "@/components/SignInCode";
import { api } from "@/lib/api";
import { readDevice, saveDevice, type Device } from "@/lib/devices";
import { errorText } from "@/lib/errors";
import { useI18n } from "@/lib/i18n";
import { AUTH_USERS_KEY, profileInitials, readProfiles } from "@/lib/profiles";
import { isAdmin, toSession, useClinic, useSession, type SessionAnswer } from "@/lib/session";
import type { TabKey } from "@/screens/tabs";

function PasswordForm() {
  const { t } = useI18n();
  const [form, setForm] = useState({ current: "", next: "" });
  const [busy, setBusy] = useState(false);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try { await api("PUT", "/me/password", form); setForm({ current: "", next: "" }); toast.success(t("passwordChanged")); }
    catch (error) { toast.error(errorText(error, t)); } finally { setBusy(false); }
  };
  return (
    <form className="form" onSubmit={(event) => void save(event)}>
      <Field label={t("currentPassword")} type="password" autoComplete="current-password" required value={form.current} onText={(current) => setForm({ ...form, current })} />
      <Field label={t("authResetTitle")} help={t("authPasswordHelp")} type="password" autoComplete="new-password" minLength={10} required value={form.next} onText={(next) => setForm({ ...form, next })} />
      <button className="btn btn--secondary" type="submit" disabled={busy}>{t("changePassword")}</button>
    </form>
  );
}

/** What the photos are taken with, and which clinic is open. Only in a clinic. */
function ClinicOptions() {
  const { t } = useI18n();
  const { change } = useSession();
  const { clinicId, clinics } = useClinic();
  const [devices, setDevices] = useState<Device[]>([]);
  const [device, setDevice] = useState(() => readDevice(clinicId) ?? "");
  useEffect(() => { void api<{ devices: Device[] }>("GET", "/devices").then((answer) => setDevices(answer.devices), () => undefined); }, []);
  const openClinic = async (id: string) => { try { change(toSession(await api<SessionAnswer>("PUT", "/session/clinic", { clinicId: id }))); } catch (error) { toast.error(errorText(error, t)); } };
  return (
    <div className="form">
      {clinics.length > 1 && <label className="field"><span className="field__label">{t("myClinics")}</span><select value={clinicId} onChange={(event) => void openClinic(event.target.value)}>{clinics.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select></label>}
      {devices.length > 0 && <label className="field"><span className="field__label">{t("myDevice")}</span><select value={devices.some(({ id }) => id === device) ? device : ""} onChange={(event) => { setDevice(event.target.value); saveDevice(clinicId, event.target.value); }}><option value="">{t("deviceUnknown")}</option>{devices.map(({ id, phone, lens, adapterVersion }) => <option key={id} value={id}>{phone}, {lens}, {adapterVersion}</option>)}</select></label>}
    </div>
  );
}

export function ProfileScreen({ onTab, onLogout }: { onTab: (tab: TabKey) => void; onLogout: () => void }) {
  const { t } = useI18n();
  const { session, change } = useSession();
  const clinic = session.mode === "clinic";
  const [name, setName] = useState(session.name);
  const [hospital, setHospital] = useState(session.hospital);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (clinic) {
      try { change(toSession(await api<SessionAnswer>("PATCH", "/me", { name }))); } catch (error) { toast.error(errorText(error, t)); return; }
    } else {
      const next = { name: name.trim() || session.name, hospital: hospital.trim() || session.hospital };
      localStorage.setItem(AUTH_USERS_KEY, JSON.stringify(readProfiles().map((profile) => (profile.id === session.id ? { ...profile, ...next } : profile))));
      change({ ...session, ...next });
    }
    toast.success(t("profileSaved"));
  };

  return (
    <div className="page page--narrow">
      <header className="page-head"><h1>{t("profile")}</h1></header>
      <section className="panel profile">
        <div className="profile__id"><span className="avatar avatar--lg">{profileInitials(name || "Dr")}</span><div><strong>{name || "—"}{!clinic && <span className="tag tag--demo">{t("demo")}</span>}</strong><span>{[session.hospital, clinic && t(`role_${session.role}`).toLowerCase()].filter(Boolean).join(", ")}</span><span>{session.email}</span></div></div>
        <form className="form" onSubmit={(event) => void save(event)}>
          <Field label={t("authYourName")} autoComplete="name" value={name} onText={setName} required />
          <Field label={t("authClinicName")} autoComplete="organization" value={clinic ? session.hospital : hospital} onText={setHospital} disabled={clinic} />
          {session.email && <Field label="Email" value={session.email} disabled />}
          <p className="field__help">{t("profileHint")}</p>
          <div className="form__actions"><button className="btn btn--primary" type="submit">{t("save")}</button><button className="btn btn--ghost" type="button" onClick={onLogout}><LogOut size={17} />{t(clinic ? "logout" : "leaveDemo")}</button></div>
        </form>
      </section>
      {clinic && <section className="panel profile"><ClinicOptions /><PasswordForm /><SignInCode /></section>}
      {isAdmin(session) && <button className="btn btn--secondary btn--block" onClick={() => onTab("clinic")}><Building2 size={18} />{t("manageClinic")}</button>}
    </div>
  );
}
