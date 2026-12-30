import { useState, type FormEvent } from "react";
import { AlertCircle, ShieldCheck } from "lucide-react";
import { LanguageSwitcher, LogoMark, Wordmark } from "@/components/Brand";
import { FundusArt } from "@/components/FundusArt";
import { useI18n } from "@/lib/i18n";
import { ACTIVE_PROFILE_KEY, AUTH_USERS_KEY, hashPassword, readProfiles, type Profile } from "@/lib/profiles";
import { uid } from "@/lib/storage";

export function AuthScreen({ onAuthenticated }: { onAuthenticated: (profile: Profile) => void }) {
  const { language, t } = useI18n();
  const ru = language === "ru"; const kk = language === "kk";
  const text = { title: ru ? "Вход в VEYA" : kk ? "VEYA жүйесіне кіру" : "Sign in to VEYA", subtitle: ru ? "Ваши скрининги будут сохранены в личном профиле." : kk ? "Скринингтеріңіз жеке профиліңізде сақталады." : "Your screenings are saved in your private profile.", login: ru ? "У меня уже есть профиль" : kk ? "Менде профиль бар" : "I already have a profile", register: ru ? "Создать профиль" : kk ? "Профиль жасау" : "Create profile", registerTitle: ru ? "Новый профиль врача" : kk ? "Жаңа дәрігер профилі" : "New clinician profile", name: ru ? "Имя врача" : kk ? "Дәрігер аты" : "Doctor name", hospital: ru ? "Клиника или больница" : kk ? "Клиника немесе аурухана" : "Clinic or hospital", email: "Email", password: ru ? "Пароль" : kk ? "Құпиясөз" : "Password", submit: ru ? "Войти" : kk ? "Кіру" : "Sign in", create: ru ? "Создать профиль" : kk ? "Профиль жасау" : "Create profile", short: ru ? "Пароль должен быть не короче 6 символов." : kk ? "Құпиясөз кемінде 6 таңбадан тұруы керек." : "Password must be at least 6 characters.", noAccount: ru ? "Нет профиля?" : kk ? "Профиль жоқ па?" : "No profile yet?" };
  const [registerMode, setRegisterMode] = useState(false); const [form, setForm] = useState({ name: "", hospital: "", email: "", password: "" }); const [error, setError] = useState(""); const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const users = readProfiles();
    const email = form.email.trim().toLowerCase();
    if (!email || !form.password || (registerMode && (!form.name.trim() || !form.hospital.trim()))) { setError(ru ? "Заполните все обязательные поля." : kk ? "Барлық міндетті өрістерді толтырыңыз." : "Fill in all required fields."); return; }
    setBusy(true);
    const hashed = await hashPassword(form.password);
    setBusy(false);
    if (registerMode) {
      if (form.password.length < 6) { setError(text.short); return; }
      if (users.some((user) => user.email === email)) { setError(ru ? "Этот email уже зарегистрирован." : kk ? "Бұл email бұрын тіркелген." : "This email is already registered."); return; }
      const profile = { id: uid(), name: form.name.trim(), hospital: form.hospital.trim(), email, password: hashed };
      localStorage.setItem(AUTH_USERS_KEY, JSON.stringify([...users, profile]));
      localStorage.setItem(ACTIVE_PROFILE_KEY, profile.id);
      onAuthenticated(profile);
      return;
    }
    const profile = users.find((user) => user.email === email && (user.password === hashed || user.password === form.password));
    if (!profile) { setError(ru ? "Неверный email или пароль." : kk ? "Email немесе құпиясөз қате." : "Incorrect email or password."); return; }
    if (profile.password !== hashed) localStorage.setItem(AUTH_USERS_KEY, JSON.stringify(users.map((user) => user.id === profile.id ? { ...user, password: hashed } : user)));
    localStorage.setItem(ACTIVE_PROFILE_KEY, profile.id);
    onAuthenticated({ ...profile, password: hashed });
  };
  return (
    <div className="auth">
      <aside className="auth__brand" aria-hidden="true">
        <div className="auth__logo"><LogoMark /><span><Wordmark /></span></div>
        <div className="auth__scope"><FundusArt className="auth__fundus" /><span className="hero__aperture" /></div>
        <p>{t("authLead")}</p>
      </aside>
      <main className="auth__main">
        <div className="auth__top"><div className="auth__logo auth__logo--mobile"><LogoMark /><span><Wordmark /></span></div><LanguageSwitcher /></div>
        <div className="auth__card">
          <FundusArt className="auth__mini" />
          <h1>{registerMode ? text.registerTitle : text.title}</h1>
          <p className="lead">{text.subtitle}</p>
          <form className="form" onSubmit={(event) => void submit(event)}>
            {registerMode && <><label className="field"><span className="field__label">{text.name}</span><input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} autoComplete="name" /></label><label className="field"><span className="field__label">{text.hospital}</span><input value={form.hospital} onChange={(event) => setForm({ ...form, hospital: event.target.value })} autoComplete="organization" /></label></>}
            <label className="field"><span className="field__label">{text.email}</span><input type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} autoComplete="email" /></label>
            <label className="field"><span className="field__label">{text.password}</span><input type="password" value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} autoComplete={registerMode ? "new-password" : "current-password"} /></label>
            {error && <p className="note note--error" role="alert"><AlertCircle size={18} />{error}</p>}
            <button className="btn btn--primary btn--block" type="submit" disabled={busy}>{registerMode ? text.create : text.submit}</button>
          </form>
          <p className="auth__switch">{!registerMode && <span>{text.noAccount}</span>}<button className="link-btn" onClick={() => { setRegisterMode(!registerMode); setError(""); }}>{registerMode ? text.login : text.register}</button></p>
          <p className="fine-print"><ShieldCheck size={15} />{t("demoAuthNote")}</p>
        </div>
      </main>
    </div>
  );
}
