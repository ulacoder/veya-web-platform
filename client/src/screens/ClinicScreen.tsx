import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AlertCircle, CalendarClock, Copy, EyeOff, FileDown, KeyRound, Loader2, Plus, Smartphone, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { Choice, Field, Switch } from "@/components/Field";
import { api } from "@/lib/api";
import type { Device } from "@/lib/devices";
import { errorText } from "@/lib/errors";
import { moment, useI18n } from "@/lib/i18n";
import { toSession, useClinic, useSession, type Role, type SessionAnswer } from "@/lib/session";

type Member = { id: string; name: string; email: string; role: Role; active: boolean; codeOn: boolean; lastLoginAt: string | null; screenings: number };
type Invite = { id: string; email: string; role: Role; expiresAt: string };
type Clinic = { members: Member[]; invites: Invite[]; usage: { plan: string; limit: number | null; used: number }; reviewed: number; blindReviewed: number; blindReview: boolean; keepYears: number | null };
type Entry = { id: string; action: string; target: string | null; at: string; user: string | null };
type Data = { clinic: Clinic; devices: Device[]; entries: Entry[] };
type Link = { address: string; text: string };
type Sent = { token: string; emailed: boolean };

const KEEP_YEARS = [1, 3, 5, 10, 25];
const NO_DEVICE = { phone: "", lens: "", adapterVersion: "" };

export function ClinicScreen() {
  const { language, t } = useI18n();
  const { change } = useSession();
  const session = useClinic();
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<"invite" | "device" | null>(null);
  const [invite, setInvite] = useState<{ email: string; role: Exclude<Role, "owner"> }>({ email: "", role: "doctor" });
  const [device, setDevice] = useState(NO_DEVICE);
  const [name, setName] = useState(session.hospital);
  const [link, setLink] = useState<Link | null>(null);
  const [heir, setHeir] = useState<Member | null>(null);
  const [proof, setProof] = useState({ password: "", code: "" });

  const load = useCallback(async () => {
    try {
      const [clinic, { devices }, { entries }] = await Promise.all([api<Clinic>("GET", "/clinic"), api<{ devices: Device[] }>("GET", "/devices"), api<{ entries: Entry[] }>("GET", "/clinic/audit")]);
      setData({ clinic, devices, entries });
      setFailed(false);
    } catch { setFailed(true); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try { await work(); setForm(null); await load(); } catch (error) { toast.error(errorText(error, t)); } finally { setBusy(false); }
  };
  const submit = (event: FormEvent, work: () => Promise<unknown>) => { event.preventDefault(); void run(work); };
  const day = (value: string) => moment(value, language);
  const showLink = (kind: "invite" | "reset", email: string, { token, emailed }: Sent) => setLink({ address: `${window.location.origin}/${kind}#${token}`, text: `${emailed ? `${t("letterSent").replace("{email}", email)} ` : ""}${t(`${kind}Link`).replace("{email}", email)}` });

  const createInvite = async () => {
    showLink("invite", invite.email, await api<Sent>("POST", "/clinic/invites", { ...invite, language }));
    setInvite({ email: "", role: "doctor" });
  };
  const resetPassword = async ({ id, email }: Member) => showLink("reset", email, await api<Sent>("POST", `/clinic/members/${id}/password-reset`, { language }));
  const switchCodeOff = ({ id, name: person }: Member) => { if (window.confirm(t("codeOffConfirm").replace("{name}", person))) void run(() => api("DELETE", `/clinic/members/${id}/code`)); };
  const giveClinic = async () => { change(toSession(await api<SessionAnswer>("POST", "/clinic/owner", { userId: heir!.id, password: proof.password, code: proof.code }))); setHeir(null); toast.success(t("ownerChanged")); };
  const keepFor = (years: number | null) => { if (!years || window.confirm(t("keepConfirm").replace("{n}", String(years)))) void run(() => api("PATCH", "/clinic", { keepYears: years })); };
  const setActive = ({ id, name: person, active }: Member) => { if (!active || window.confirm(t("disableConfirm").replace("{name}", person))) void run(() => api("PATCH", `/clinic/members/${id}`, { active: !active })); };
  const rename = async () => { await api("PATCH", "/clinic", { name }); change({ ...session, hospital: name, clinics: session.clinics.map((item) => (item.id === session.clinicId ? { ...item, name } : item)) }); toast.success(t("settingsSaved")); };
  const addDevice = async () => { await api("POST", "/devices", device); setDevice(NO_DEVICE); };
  const copyLink = async () => { try { await navigator.clipboard.writeText(link!.address); toast.success(t("copied")); } catch { /* the link is on the screen */ } };

  if (!data) return (
    <div className="page page--narrow"><header className="page-head"><h1>{t("clinicTitle")}</h1></header>
      {failed ? <p className="note note--error" role="alert"><AlertCircle size={18} /><span>{t("authServerDown")} <button className="link-btn" onClick={() => void load()}>{t("retry")}</button></span></p> : <p className="note" role="status"><Loader2 size={18} className="spin" /></p>}
    </div>
  );
  const { clinic: { members, invites, usage, reviewed, blindReviewed, blindReview, keepYears }, devices, entries } = data;
  const roles: Exclude<Role, "owner">[] = session.role === "owner" ? ["doctor", "nurse", "admin"] : ["doctor", "nurse"];
  const mayManage = (member: Member) => member.id !== session.id && member.role !== "owner" && (session.role === "owner" || member.role !== "admin");
  const names = new Map(members.map((member) => [member.id, member.name]));
  /** A log entry points to ids and roles. A colleague's id is shown as a name, the rest as it is. */
  const targetOf = ({ target }: Entry) => (target ?? "").split(" ").map((part) => names.get(part) ?? (["admin", "doctor", "nurse"].includes(part) ? t(`role_${part}`).toLowerCase() : part.slice(0, 8))).join(", ");

  return (
    <div className="page page--narrow">
      <header className="page-head"><h1>{t("clinicTitle")}</h1></header>
      {!session.realPatients && <p className="note note--error" role="alert"><AlertCircle size={18} />{t("foreignServer")}</p>}
      <section className="kpis" aria-label={session.hospital}>
        <div className="kpi"><span className="kpi__label">{t("usageMonth")}</span><strong className="kpi__value">{usage.used}</strong><span className="kpi__meta">{usage.plan === "pilot" ? t("planPilot") : `${usage.plan}, ${usage.limit ?? "∞"}`}</span></div>
        <div className="kpi"><span className="kpi__label">{t("reviewedCount")}</span><strong className="kpi__value">{reviewed}</strong></div>
        <div className="kpi"><span className="kpi__label">{t("staff")}</span><strong className="kpi__value">{members.filter(({ active }) => active).length}</strong></div>
      </section>

      <section className="group clinic-group">
        <div className="group__head"><h2>{t("staff")}</h2><button className="btn btn--primary btn--sm" onClick={() => setForm(form === "invite" ? null : "invite")}><UserPlus size={16} />{t("invite")}</button></div>
        {link && <div className="clinic-link" role="status"><KeyRound size={20} /><div><span>{link.text}</span><code>{link.address}</code></div><button className="btn btn--secondary btn--sm" onClick={() => void copyLink()}><Copy size={16} />{t("copy")}</button><button className="btn btn--ghost btn--sm" onClick={() => setLink(null)}>{t("doneShort")}</button></div>}
        {form === "invite" && <form className="panel form clinic-form" onSubmit={(event) => submit(event, createInvite)}>
          <Field label="Email" type="email" required autoComplete="off" value={invite.email} onText={(email) => setInvite({ ...invite, email })} />
          <Choice label={t("role")} value={invite.role} onChange={(role) => setInvite({ ...invite, role })} options={roles.map((role) => ({ value: role, label: t(`role_${role}`) }))} />
          <button className="btn btn--primary" type="submit" disabled={busy}>{t("inviteCreate")}</button>
        </form>}
        <div className="group__body">
          {members.map((member) => (
            <div className={`setting clinic-row${member.active ? "" : " is-off"}`} key={member.id}>
              <div className="setting__text"><strong>{member.name}{member.id === session.id && ` (${t("you")})`}</strong><span>{member.email}</span><span>{[t(`role_${member.role}`), t("screeningsCount").replace("{n}", String(member.screenings)), !member.active ? t("switchedOff") : member.lastLoginAt ? t("lastSignIn").replace("{date}", day(member.lastLoginAt)) : t("neverSignedIn"), ...(member.codeOn ? [t("codeMember")] : [])].join(", ")}</span></div>
              {mayManage(member) && <div className="clinic-row__do">
                <select aria-label={t("role")} value={member.role} disabled={busy} onChange={(event) => void run(() => api("PATCH", `/clinic/members/${member.id}`, { role: event.target.value }))}>{roles.map((role) => <option key={role} value={role}>{t(`role_${role}`)}</option>)}</select>
                <button className="btn btn--secondary btn--sm" disabled={busy} onClick={() => void run(() => resetPassword(member))}>{t("resetPassword")}</button>
                {member.codeOn && <button className="btn btn--secondary btn--sm" disabled={busy} onClick={() => switchCodeOff(member)}>{t("codeTurnOff")}</button>}
                {session.role === "owner" && member.role === "admin" && member.active && <button className="btn btn--secondary btn--sm" disabled={busy} onClick={() => { setProof({ password: "", code: "" }); setHeir(heir?.id === member.id ? null : member); }}>{t("makeOwner")}</button>}
                <button className={`btn btn--sm ${member.active ? "btn--danger" : "btn--secondary"}`} disabled={busy} onClick={() => setActive(member)}>{t(member.active ? "disable" : "enable")}</button>
              </div>}
              {heir?.id === member.id && <form className="form clinic-form" onSubmit={(event) => submit(event, giveClinic)}>
                <p className="note note--warn">{t("makeOwnerHelp").replace("{name}", member.name)}</p>
                <Field label={t("currentPassword")} type="password" autoComplete="current-password" required value={proof.password} onText={(password) => setProof({ ...proof, password })} />
                {session.code === "on" && <Field label={t("codeOrSpare")} autoComplete="one-time-code" required value={proof.code} onText={(code) => setProof({ ...proof, code })} />}
                <div className="form__actions"><button className="btn btn--danger" type="submit" disabled={busy}>{t("makeOwner")}</button><button className="btn btn--ghost" type="button" onClick={() => setHeir(null)}>{t("cancel")}</button></div>
              </form>}
            </div>
          ))}
          {invites.map(({ id, email, role, expiresAt }) => (
            <div className="setting clinic-row" key={id}>
              <div className="setting__text"><strong>{email}</strong><span>{t(`role_${role}`)}. {t("invited").replace("{date}", day(expiresAt))}</span></div>
              <div className="clinic-row__do"><button className="btn btn--danger btn--sm" disabled={busy} onClick={() => void run(() => api("DELETE", `/clinic/invites/${id}`))}>{t("revoke")}</button></div>
            </div>
          ))}
        </div>
      </section>

      <section className="group clinic-group">
        <div className="group__head"><h2>{t("devices")}</h2><button className="btn btn--secondary btn--sm" onClick={() => setForm(form === "device" ? null : "device")}><Plus size={16} />{t("addDevice")}</button></div>
        {form === "device" && <form className="panel form clinic-form" onSubmit={(event) => submit(event, addDevice)}>
          <Field label={t("phone")} required placeholder="iPhone 13" value={device.phone} onText={(phone) => setDevice({ ...device, phone })} />
          <Field label={t("lens")} required placeholder="20D" value={device.lens} onText={(lens) => setDevice({ ...device, lens })} />
          <Field label={t("adapterVersion")} required placeholder="v41" value={device.adapterVersion} onText={(adapterVersion) => setDevice({ ...device, adapterVersion })} />
          <button className="btn btn--primary" type="submit" disabled={busy}>{t("save")}</button>
        </form>}
        <div className="group__body">
          {devices.map(({ id, phone, lens, adapterVersion }) => <div className="setting clinic-row" key={id}><span className="setting__icon"><Smartphone size={18} /></span><div className="setting__text"><strong>{phone}</strong><span>{lens}, {adapterVersion}</span></div><div className="clinic-row__do"><button className="btn btn--danger btn--sm" disabled={busy} onClick={() => void run(() => api("DELETE", `/devices/${id}`))}>{t("retire")}</button></div></div>)}
          {!devices.length && <div className="setting"><div className="setting__text"><span>{t("devicesHelp")}</span></div></div>}
        </div>
      </section>

      <section className="group clinic-group">
        <div className="group__head"><h2>{t("secData")}</h2></div>
        <div className="group__body">
          <form className="field field--inset clinic-name" onSubmit={(event) => submit(event, rename)}><Field label={t("authClinicName")} required value={name} onText={setName} />{name.trim() !== session.hospital && <button className="btn btn--secondary btn--sm" type="submit" disabled={busy}>{t("save")}</button>}</form>
          <div className="setting clinic-row"><span className="setting__icon"><EyeOff size={18} /></span><div className="setting__text"><strong>{t("blindMode")}</strong><span>{t("blindModeHelp")}{blindReviewed > 0 && ` ${t("blindCount").replace("{n}", String(blindReviewed))}`}</span></div><div className="clinic-row__do"><Switch label={t("blindMode")} checked={blindReview} disabled={busy} onChange={() => void run(() => api("PATCH", "/clinic", { blindReview: !blindReview }))} /></div></div>
          <div className="setting clinic-row"><span className="setting__icon"><CalendarClock size={18} /></span><div className="setting__text"><strong>{t("keepTitle")}</strong><span>{t("keepHelp")}</span></div><div className="clinic-row__do"><select aria-label={t("keepTitle")} value={keepYears ?? ""} disabled={busy} onChange={(event) => keepFor(Number(event.target.value) || null)}><option value="">{t("keepAlways")}</option>{[...new Set([...KEEP_YEARS, ...(keepYears ? [keepYears] : [])])].sort((a, b) => a - b).map((years) => <option key={years} value={years}>{t("keepYears").replace("{n}", String(years))}</option>)}</select></div></div>
          <div className="setting clinic-row"><span className="setting__icon setting__icon--violet"><FileDown size={18} /></span><div className="setting__text"><strong>{t("pilotData")}</strong><span>{t("pilotDataHelp")}</span></div><div className="clinic-row__do"><a className="btn btn--secondary btn--sm" href="/api/clinic/reviews.csv" download>{t("downloadCsv")}</a></div></div>
        </div>
      </section>

      <section className="group clinic-group">
        <div className="group__head"><h2>{t("auditLog")}</h2></div>
        <div className="panel clinic-log"><p className="field__help">{t("auditHelp")}</p>
          <ol>{entries.map((entry) => <li key={entry.id}><time>{day(entry.at)}</time><span><strong>{t(`act_${entry.action}`)}</strong> {entry.user}</span><span>{targetOf(entry)}</span></li>)}</ol>
        </div>
      </section>
    </div>
  );
}
