import { useState, type FormEvent } from "react";
import { LogOut } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/lib/i18n";
import { activeProfile, AUTH_USERS_KEY, profileInitials, readProfiles } from "@/lib/profiles";
import { notifyHistory } from "@/lib/scans";

export function ProfileScreen({ onLogout }: { onLogout: () => void }) {
  const { language } = useI18n(); const current = activeProfile();
  const ru = language === "ru"; const kk = language === "kk";
  const text = { title: ru ? "Профиль" : kk ? "Профиль" : "Profile", name: ru ? "Имя врача" : kk ? "Дәрігер аты" : "Doctor name", hospital: ru ? "Больница или клиника" : kk ? "Аурухана немесе клиника" : "Hospital or clinic", email: "Email", save: ru ? "Сохранить изменения" : kk ? "Өзгерістерді сақтау" : "Save changes", logout: ru ? "Выйти из аккаунта" : kk ? "Аккаунттан шығу" : "Log out", saved: ru ? "Профиль сохранён" : kk ? "Профиль сақталды" : "Profile saved", hint: ru ? "Имя врача и клиника печатаются в PDF-отчётах." : kk ? "Дәрігер аты мен клиника PDF есептерде басылады." : "Your name and clinic are printed on PDF reports." };
  const [name, setName] = useState(current?.name || ""); const [hospital, setHospital] = useState(current?.hospital || "");
  const save = (event: FormEvent) => { event.preventDefault(); if (!current) return; const next = readProfiles().map((profile) => profile.id === current.id ? { ...profile, name: name.trim() || profile.name, hospital: hospital.trim() || profile.hospital } : profile); localStorage.setItem(AUTH_USERS_KEY, JSON.stringify(next)); notifyHistory(); toast.success(text.saved); };
  return (
    <div className="page page--narrow">
      <header className="page-head"><h1>{text.title}</h1></header>
      <section className="panel profile">
        <div className="profile__id"><span className="avatar avatar--lg">{profileInitials(name || "Dr")}</span><div><strong>{name || "—"}</strong><span>{hospital}</span><span>{current?.email}</span></div></div>
        <form className="form" onSubmit={save}>
          <label className="field"><span className="field__label">{text.name}</span><input value={name} onChange={(event) => setName(event.target.value)} autoComplete="name" /></label>
          <label className="field"><span className="field__label">{text.hospital}</span><input value={hospital} onChange={(event) => setHospital(event.target.value)} autoComplete="organization" /></label>
          <label className="field"><span className="field__label">{text.email}</span><input value={current?.email || ""} disabled /></label>
          <p className="field__help">{text.hint}</p>
          <div className="form__actions"><button className="btn btn--primary" type="submit">{text.save}</button><button className="btn btn--ghost" type="button" onClick={onLogout}><LogOut size={17} />{text.logout}</button></div>
        </form>
      </section>
    </div>
  );
}
