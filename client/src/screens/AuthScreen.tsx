import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { AlertCircle, CircleCheck, FlaskConical, Info } from "lucide-react";
import { LanguageSwitcher, LogoMark, Wordmark } from "@/components/Brand";
import { Field } from "@/components/Field";
import { FundusArt } from "@/components/FundusArt";
import { api, ApiError, readStatus, type ServerStatus } from "@/lib/api";
import { errorText } from "@/lib/errors";
import { useI18n } from "@/lib/i18n";
import { hashPassword, readProfiles } from "@/lib/profiles";
import { openDemo, toSession, type Role, type Session, type SessionAnswer } from "@/lib/session";

/** A link from an administrator: /invite#token or /reset#token. The part after "#" never reaches a server's log. */
export type AuthLink = { kind: "invite" | "reset"; token: string };
type Mode = "login" | "register" | "forgot" | AuthLink["kind"];
type Invite = { clinic: string; email: string; role: Role; hasAccount: boolean };

const EMPTY = { clinic: "", name: "", email: "", password: "", code: "", phoneCode: "" };
const TITLES = { login: "authTitle", register: "authRegisterTitle", forgot: "authForgot", invite: "authInviteTitle", reset: "authResetTitle" };
const SUBMIT = { login: "authSignIn", register: "authRegister", forgot: "authSendLink", invite: "authJoin", reset: "save" };

export function AuthScreen({ link, onSession }: { link: AuthLink | null; onSession: (session: Session) => void }) {
  const { language, t } = useI18n();
  const [mode, setMode] = useState<Mode>(link?.kind ?? "login");
  const [status, setStatus] = useState<ServerStatus | null>(null);
  const [invite, setInvite] = useState<Invite | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [askCode, setAskCode] = useState(false); // the password was right, and this person also signs in with a code
  const field = (key: keyof typeof EMPTY) => ({ value: form[key], onText: (value: string) => setForm((now) => ({ ...now, [key]: value })), required: true });
  const switchTo = (next: Mode) => { setMode(next); setError(""); setNotice(""); setAskCode(false); setForm((now) => ({ ...now, password: "", phoneCode: "" })); };

  const checkServer = () => { setStatus(null); void readStatus().then(setStatus); };
  useEffect(checkServer, []);
  useEffect(() => {
    if (link?.kind !== "invite") return;
    void api<Invite>("POST", "/invites/lookup", { token: link.token }).then(setInvite, (reason) => { switchTo("login"); setError(errorText(reason, t)); });
  }, [link]);

  const run = async () => {
    const { clinic, name, email, password, code, phoneCode } = form;
    if (mode === "forgot") {
      await api("POST", "/password-resets", { email, language });
      switchTo("login");
      setNotice(t("authLinkSent").replace("{email}", email));
      return;
    }
    if (mode === "reset") {
      const done = await api<{ email: string }>("POST", "/password-resets/use", { token: link!.token, password });
      switchTo("login");
      setForm({ ...EMPTY, email: done.email });
      setNotice(t("authResetDone"));
      return;
    }
    if (mode === "login" && status?.state === "off") { // a profile this browser had before there were accounts
      const hash = await hashPassword(password);
      const profile = readProfiles().find((item) => item.email === email.trim().toLowerCase() && (item.password === hash || item.password === password));
      if (profile) onSession(openDemo(profile)); else setError(t("err_wrong_credentials"));
      return;
    }
    const answer = mode === "login" ? await api<SessionAnswer>("POST", "/session", { email, password, code: phoneCode })
      : mode === "register" ? await api<SessionAnswer>("POST", "/clinics", { clinic, name, email, password, code })
      : await api<SessionAnswer>("POST", "/invites/accept", { token: link!.token, password, code: phoneCode, ...(invite!.hasAccount ? {} : { name }) });
    onSession(toSession(answer));
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true); setError(""); setNotice("");
    try { await run(); } catch (reason) {
      if (reason instanceof ApiError && reason.code === "code_required") setAskCode(true); else setError(errorText(reason, t));
    } finally { setBusy(false); }
  };

  const newPassword = <Field label={t("authPassword")} help={t("authPasswordHelp")} type="password" autoComplete="new-password" minLength={10} {...field("password")} />;
  const oldPassword = <Field label={t("authPassword")} type="password" autoComplete="current-password" {...field("password")} />;
  const phoneCode = askCode && <Field label={t("codeOrSpare")} help={t("codeWhere")} autoComplete="one-time-code" autoFocus {...field("phoneCode")} />;
  const fields: Record<Mode, ReactNode> = {
    login: <><Field label="Email" type="email" autoComplete="email" {...field("email")} />{oldPassword}{phoneCode}</>,
    forgot: <Field label="Email" type="email" autoComplete="email" {...field("email")} />,
    register: <>
      <Field label={t("authClinicName")} autoComplete="organization" {...field("clinic")} />
      <Field label={t("authYourName")} autoComplete="name" {...field("name")} />
      <Field label="Email" type="email" autoComplete="email" {...field("email")} />
      {newPassword}
      {status?.signup === "code" && <Field label={t("authCode")} help={t("authCodeHelp")} autoComplete="off" {...field("code")} />}
    </>,
    invite: invite && <><Field label="Email" value={invite.email} disabled autoComplete="email" />{invite.hasAccount ? <>{oldPassword}{phoneCode}</> : <><Field label={t("authYourName")} autoComplete="name" {...field("name")} />{newPassword}</>}</>,
    reset: newPassword,
  };
  const lead = mode === "register" ? t("authRegisterText")
    : mode === "invite" ? invite && `${t("authInviteText").replace("{clinic}", invite.clinic).replace("{role}", t(`role_${invite.role}`).toLowerCase())} ${invite.hasAccount ? t("authInviteKnown") : ""}`
    : mode === "login" ? t("authSubtitle") : mode === "forgot" ? t("authForgotText") : "";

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
          <h1>{t(TITLES[mode])}</h1>
          <p className="lead">{lead}</p>
          {status?.state === "off" && <p className="note auth__note"><Info size={18} />{t("authServerOff")}</p>}
          {status?.state === "unreachable" && <p className="note note--warn auth__note" role="alert"><AlertCircle size={18} /><span>{t("authServerDown")} <button className="link-btn" onClick={checkServer}>{t("retry")}</button></span></p>}
          {mode === "register" && status && !status.realPatients && <p className="note note--warn auth__note"><AlertCircle size={18} />{t("foreignServer")}</p>}
          {notice && <p className="note auth__note" role="status"><CircleCheck size={18} />{notice}</p>}
          <form className="form" onSubmit={(event) => void submit(event)}>
            {fields[mode]}
            {error && <p className="note note--error" role="alert"><AlertCircle size={18} />{error}</p>}
            <button className="btn btn--primary btn--block" type="submit" disabled={busy || (mode === "invite" && !invite)}>{t(SUBMIT[mode])}</button>
          </form>
          {mode === "login" && status?.state === "ok" && status.mail && <p className="auth__switch"><button className="link-btn" onClick={() => switchTo("forgot")}>{t("authForgot")}</button></p>}
          {mode === "forgot" && <p className="auth__switch"><button className="link-btn" onClick={() => switchTo("login")}>{t("back")}</button></p>}
          {mode === "login" && status?.state === "ok" && !status.mail && <details className="auth__forgot"><summary>{t("authForgot")}</summary><p>{t("authForgotHelp")}</p></details>}
          {mode === "login" && status?.state === "ok" && status.signup !== "closed" && <p className="auth__switch"><span>{t("authNoClinic")}</span><button className="link-btn" onClick={() => switchTo("register")}>{t("authRegister")}</button></p>}
          {mode === "register" && <p className="auth__switch"><button className="link-btn" onClick={() => switchTo("login")}>{t("authHaveAccount")}</button></p>}
          {mode === "login" && <div className="auth__demo"><button className="btn btn--secondary btn--block" onClick={() => onSession(openDemo())}><FlaskConical size={18} />{t("authDemo")}</button><p className="fine-print">{t("authDemoHelp")}</p></div>}
        </div>
      </main>
    </div>
  );
}
