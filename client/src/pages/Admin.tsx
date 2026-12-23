import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AlertCircle, Copy, KeyRound, Loader2, RotateCcw, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { ApiError, api } from "@/lib/cloud";

type Language = "en" | "ru" | "kk";
type Member = { id: string; name: string; email: string; role: "admin" | "doctor"; active: boolean; lastLoginAt: string | null; screenings: number };
type Overview = { totals: { total: number; patients: number; referred: number; dr: number; glaucoma: number; cataract: number }; users: Member[]; days: { day: string; count: number }[] };
type Entry = { id: string; action: string; target: string | null; ip: string | null; at: string; user: string | null };

const TEXT = {
  ru: { title: "Админ-панель", screenings: "Скринингов", patients: "Пациентов", referred: "Направить к врачу", days: "Скрининги за 14 дней", findings: "Выявленные признаки", dr: "Ретинопатия", glaucoma: "Глаукома", cataract: "Катаракта", team: "Сотрудники", add: "Добавить", name: "Имя", role: "Роль", doctor: "Врач", admin: "Администратор", create: "Создать доступ", cancel: "Отмена", never: "ещё не входил", last: "вход", you: "вы", off: "отключён", disable: "Отключить", enable: "Включить", reset: "Новый пароль", resetAsk: "Выдать новый временный пароль? Старый перестанет работать, сотрудник выйдет со всех устройств.", disableAsk: "Отключить доступ? Сотрудник сразу выйдет со всех устройств. Его скрининги останутся.", temp: "Временный пароль для", tempHelp: "Показывается один раз. При первом входе сотрудник задаст свой.", copy: "Скопировать", copied: "Скопировано", done: "Готово", log: "Журнал действий", logHelp: "Последние 100 записей. Изменить или удалить их через приложение нельзя.", failed: "Не удалось загрузить данные.", retry: "Повторить", exists: "Этот email уже занят.", invalid: "Проверьте имя и email.", error: "Не получилось. Попробуйте ещё раз.", refresh: "Обновить" },
  kk: { title: "Әкімші панелі", screenings: "Скрининг", patients: "Пациент", referred: "Дәрігерге жіберу", days: "14 күндегі скринингтер", findings: "Анықталған белгілер", dr: "Ретинопатия", glaucoma: "Глаукома", cataract: "Катаракта", team: "Қызметкерлер", add: "Қосу", name: "Аты", role: "Рөлі", doctor: "Дәрігер", admin: "Әкімші", create: "Рұқсат беру", cancel: "Бас тарту", never: "әлі кірмеген", last: "кірді", you: "сіз", off: "өшірілген", disable: "Өшіру", enable: "Қосу", reset: "Жаңа құпиясөз", resetAsk: "Жаңа уақытша құпиясөз беру керек пе? Ескісі жұмысын тоқтатады, қызметкер барлық құрылғыдан шығады.", disableAsk: "Рұқсатты өшіру керек пе? Қызметкер барлық құрылғыдан бірден шығады. Скринингтері сақталады.", temp: "Уақытша құпиясөз:", tempHelp: "Бір рет қана көрсетіледі. Алғаш кіргенде қызметкер өз құпиясөзін қояды.", copy: "Көшіру", copied: "Көшірілді", done: "Дайын", log: "Әрекеттер журналы", logHelp: "Соңғы 100 жазба. Оларды қолданба арқылы өзгертуге не жоюға болмайды.", failed: "Деректер жүктелмеді.", retry: "Қайталау", exists: "Бұл email бос емес.", invalid: "Аты мен email-ді тексеріңіз.", error: "Орындалмады. Қайталап көріңіз.", refresh: "Жаңарту" },
  en: { title: "Admin panel", screenings: "Screenings", patients: "Patients", referred: "Refer to a doctor", days: "Screenings, last 14 days", findings: "Signs found", dr: "Retinopathy", glaucoma: "Glaucoma", cataract: "Cataract", team: "Staff", add: "Add", name: "Name", role: "Role", doctor: "Doctor", admin: "Administrator", create: "Create access", cancel: "Cancel", never: "never signed in", last: "signed in", you: "you", off: "disabled", disable: "Disable", enable: "Enable", reset: "New password", resetAsk: "Issue a new temporary password? The old one stops working and the person is signed out everywhere.", disableAsk: "Disable access? The person is signed out everywhere at once. Their screenings stay.", temp: "Temporary password for", tempHelp: "Shown once. The person sets their own at the first sign-in.", copy: "Copy", copied: "Copied", done: "Done", log: "Activity log", logHelp: "Last 100 entries. They cannot be changed or deleted in the app.", failed: "Could not load the data.", retry: "Try again", exists: "This email is already taken.", invalid: "Check the name and the email.", error: "That did not work. Please try again.", refresh: "Refresh" },
} satisfies Record<Language, Record<string, string>>;

const ACTIONS: Record<string, Record<Language, string>> = {
  "login": { ru: "Вход", kk: "Кіру", en: "Signed in" },
  "login.failed": { ru: "Неудачный вход", kk: "Сәтсіз кіру", en: "Failed sign-in" },
  "password.change": { ru: "Смена пароля", kk: "Құпиясөз өзгертілді", en: "Password changed" },
  "clinic.create": { ru: "Создана клиника", kk: "Клиника құрылды", en: "Clinic created" },
  "screening.save": { ru: "Сохранён скрининг", kk: "Скрининг сақталды", en: "Screening saved" },
  "screening.open": { ru: "Открыт скрининг", kk: "Скрининг ашылды", en: "Screening opened" },
  "screening.restore": { ru: "Восстановлен скрининг", kk: "Скрининг қалпына келтірілді", en: "Screening restored" },
  "screening.delete": { ru: "Удалён скрининг", kk: "Скрининг жойылды", en: "Screening deleted" },
  "user.create": { ru: "Добавлен сотрудник", kk: "Қызметкер қосылды", en: "Staff added" },
  "user.disable": { ru: "Доступ отключён", kk: "Рұқсат өшірілді", en: "Access disabled" },
  "user.enable": { ru: "Доступ включён", kk: "Рұқсат қосылды", en: "Access enabled" },
  "user.reset": { ru: "Выдан новый пароль", kk: "Жаңа құпиясөз берілді", en: "New password issued" },
};

export default function AdminScreen({ language, userId }: { language: Language; userId: string }) {
  const text = TEXT[language];
  const [data, setData] = useState<{ overview: Overview; entries: Entry[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: "", email: "", role: "doctor" });
  const [issued, setIssued] = useState<{ name: string; password: string } | null>(null);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const [overview, log] = await Promise.all([api<Overview>("GET", "/admin/overview"), api<{ entries: Entry[] }>("GET", "/admin/audit")]);
      setData({ overview, entries: log.entries });
    } catch { setFailed(true); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try { await work(); await load(); }
    catch (error) { toast.error(error instanceof ApiError && error.code === "already_exists" ? text.exists : error instanceof ApiError && error.code === "invalid_input" ? text.invalid : text.error); }
    finally { setBusy(false); }
  };
  const create = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const { temporaryPassword } = await api<{ temporaryPassword: string }>("POST", "/admin/users", form);
      setIssued({ name: form.name, password: temporaryPassword });
      setForm({ name: "", email: "", role: "doctor" });
      setAdding(false);
    });
  };
  const reset = (member: Member) => { if (window.confirm(text.resetAsk)) void run(async () => { const { temporaryPassword } = await api<{ temporaryPassword: string }>("POST", `/admin/users/${member.id}/reset`); setIssued({ name: member.name, password: temporaryPassword }); }); };
  const toggle = (member: Member) => { if (!member.active || window.confirm(text.disableAsk)) void run(() => api("PATCH", `/admin/users/${member.id}`, { active: !member.active })); };
  const copy = async () => { try { await navigator.clipboard.writeText(issued!.password); toast.success(text.copied); } catch { /* the password is on the screen */ } };
  const when = (value: string) => new Date(value).toLocaleString(language === "en" ? "en-GB" : "ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

  if (!data) return (
    <div className="page"><header className="page-head"><h1>{text.title}</h1></header>
      {failed ? <div className="panel admin-failed"><p className="note note--error" role="alert"><AlertCircle size={18} />{text.failed}</p><button className="btn btn--secondary btn--sm" onClick={() => void load()}>{text.retry}</button></div> : <p className="note" role="status"><Loader2 size={18} className="spin" /></p>}
    </div>
  );
  const { totals, users, days } = data.overview;
  const peak = Math.max(1, ...days.map((day) => day.count));
  const findings = [["dr", totals.dr], ["glaucoma", totals.glaucoma], ["cataract", totals.cataract]] as const;
  return (
    <div className="page">
      <header className="page-head page-head--row"><h1>{text.title}</h1><button className="btn btn--secondary btn--sm" onClick={() => void load()}><RotateCcw size={16} />{text.refresh}</button></header>
      {failed && <p className="note note--error" role="alert"><AlertCircle size={18} />{text.failed}</p>}
      <section className="kpis" aria-label={text.title}>
        <div className="kpi"><span className="kpi__label">{text.screenings}</span><strong className="kpi__value">{totals.total}</strong></div>
        <div className="kpi"><span className="kpi__label">{text.patients}</span><strong className="kpi__value">{totals.patients}</strong></div>
        <div className="kpi kpi--risk"><span className="kpi__label">{text.referred}</span><strong className="kpi__value">{totals.referred}</strong></div>
      </section>
      <div className="admin-grid">
        <section className="panel"><h2 className="admin-h">{text.days}</h2>
          <ol className="admin-days">{days.map(({ day, count }) => <li key={day} aria-label={`${day}: ${count}`}><b>{count || ""}</b><i style={{ height: `${Math.round((count / peak) * 88)}px` }} /><small>{Number(day.slice(8))}</small></li>)}</ol>
        </section>
        <section className="panel"><h2 className="admin-h">{text.findings}</h2>
          <ul className="admin-findings">{findings.map(([key, count]) => <li key={key}><span className={`cond-dot cond-dot--${key}`} /><span>{text[key]}</span><strong>{count}</strong></li>)}</ul>
        </section>
      </div>

      <section className="group admin-group">
        <div className="group__head"><h2>{text.team}</h2>{!adding && <button className="btn btn--primary btn--sm" onClick={() => setAdding(true)}><UserPlus size={16} />{text.add}</button>}</div>
        {issued && <div className="admin-issued" role="status"><KeyRound size={20} /><div><span>{text.temp} {issued.name}</span><code>{issued.password}</code><small>{text.tempHelp}</small></div><button className="btn btn--secondary btn--sm" onClick={() => void copy()}><Copy size={16} />{text.copy}</button><button className="btn btn--ghost btn--sm" onClick={() => setIssued(null)}>{text.done}</button></div>}
        {adding && <form className="panel form admin-form" onSubmit={create}>
          <label className="field"><span className="field__label">{text.name}</span><input required maxLength={200} autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoComplete="off" /></label>
          <label className="field"><span className="field__label">Email</span><input required type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} autoComplete="off" /></label>
          <div className="field"><span className="field__label" id="role-label">{text.role}</span><div className="seg" role="radiogroup" aria-labelledby="role-label">{(["doctor", "admin"] as const).map((role) => <button key={role} type="button" role="radio" aria-checked={form.role === role} className={form.role === role ? "is-active" : ""} onClick={() => setForm({ ...form, role })}>{text[role]}</button>)}</div></div>
          <div className="form__actions"><button className="btn btn--primary" type="submit" disabled={busy}>{text.create}</button><button className="btn btn--ghost" type="button" onClick={() => setAdding(false)}>{text.cancel}</button></div>
        </form>}
        <div className="group__body">{users.map((member) => (
          <div className={`setting admin-member${member.active ? "" : " is-off"}`} key={member.id}>
            <div className="setting__text"><strong>{member.name}{member.id === userId && ` (${text.you})`}</strong><span>{member.email}</span><span>{[text[member.role], `${text.screenings.toLowerCase()}: ${member.screenings}`, member.active ? (member.lastLoginAt ? `${text.last} ${when(member.lastLoginAt)}` : text.never) : text.off].join(", ")}</span></div>
            {member.id !== userId && <div className="admin-member__do"><button className="btn btn--secondary btn--sm" disabled={busy} onClick={() => reset(member)}>{text.reset}</button><button className={`btn btn--sm ${member.active ? "btn--danger" : "btn--secondary"}`} disabled={busy} onClick={() => toggle(member)}>{member.active ? text.disable : text.enable}</button></div>}
          </div>))}</div>
      </section>

      <section className="group admin-group">
        <div className="group__head"><h2>{text.log}</h2></div>
        <div className="panel admin-log"><p className="field__help">{text.logHelp}</p>
          <ol>{data.entries.map((entry) => <li key={entry.id}><time>{when(entry.at)}</time><span><strong>{ACTIONS[entry.action]?.[language] ?? entry.action}</strong> {entry.user}</span><span className="admin-log__target">{entry.target?.replace(/^local-/, "").slice(0, 40)}</span></li>)}</ol>
        </div>
      </section>
    </div>
  );
}
