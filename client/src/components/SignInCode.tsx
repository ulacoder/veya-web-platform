import { useState, type FormEvent } from "react";
import { Copy, ShieldCheck } from "lucide-react";
import qrcode from "qrcode-generator";
import { toast } from "sonner";
import { Field } from "@/components/Field";
import { api } from "@/lib/api";
import { errorText } from "@/lib/errors";
import { useI18n } from "@/lib/i18n";
import { useClinic, useSession } from "@/lib/session";

function QrCode({ text, label }: { text: string; label: string }) {
  const code = qrcode(0, "M");
  code.addData(text);
  code.make();
  const size = code.getModuleCount();
  let path = "";
  for (let row = 0; row < size; row++) for (let column = 0; column < size; column++) if (code.isDark(row, column)) path += `M${column} ${row}h1v1h-1z`;
  return <svg className="qr" viewBox={`-3 -3 ${size + 6} ${size + 6}`} role="img" aria-label={label} shapeRendering="crispEdges"><path d={path} /></svg>;
}

type Step = { name: "closed" } | { name: "password" } | { name: "scan"; secret: string; address: string } | { name: "spare"; codes: string[] };

/** Sign-in with a code from an authenticator app: switching on, the spare codes, switching off. */
export function SignInCode() {
  const { t } = useI18n();
  const { change } = useSession();
  const session = useClinic();
  const [step, setStep] = useState<Step>({ name: "closed" });
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const on = session.code === "on";
  if (session.code === "unavailable") return null;

  const clear = () => { setPassword(""); setCode(""); };
  const close = () => { clear(); setStep({ name: "closed" }); };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      if (step.name === "scan") {
        const { spare } = await api<{ spare: string[] }>("PUT", "/me/code", { code });
        change({ ...session, code: "on" });
        setStep({ name: "spare", codes: spare });
      } else if (on) {
        await api("POST", "/me/code/off", { password, code });
        change({ ...session, code: "off" });
        toast.success(t("codeOffDone"));
        setStep({ name: "closed" });
      } else setStep({ name: "scan", ...(await api<{ secret: string; address: string }>("POST", "/me/code", { password })) });
      clear();
    } catch (error) { toast.error(errorText(error, t)); } finally { setBusy(false); }
  };
  const copy = async (text: string) => { try { await navigator.clipboard.writeText(text); toast.success(t("copied")); } catch { /* it is on the screen */ } };
  const codeField = <Field label={t(on ? "codeOrSpare" : "codeDigits")} required autoComplete="one-time-code" inputMode={on ? "text" : "numeric"} value={code} onText={setCode} />;

  return (
    <div className="form sign-in-code">
      <div className="setting clinic-row"><span className="setting__icon"><ShieldCheck size={18} /></span>
        <div className="setting__text"><strong>{t("codeTitle")}{on && <span className="tag">{t("codeIsOn")}</span>}</strong><span>{t("codeHelp")}</span></div>
        {step.name === "closed" && <div className="clinic-row__do"><button className="btn btn--secondary btn--sm" type="button" onClick={() => setStep({ name: "password" })}>{t(on ? "codeTurnOff" : "codeTurnOn")}</button></div>}
      </div>
      {step.name === "password" && <form className="form" onSubmit={(event) => void submit(event)}>
        <Field label={t("currentPassword")} type="password" autoComplete="current-password" required value={password} onText={setPassword} />
        {on && codeField}
        <div className="form__actions"><button className={`btn ${on ? "btn--danger" : "btn--primary"}`} type="submit" disabled={busy}>{t(on ? "codeTurnOff" : "next")}</button><button className="btn btn--ghost" type="button" onClick={close}>{t("cancel")}</button></div>
      </form>}
      {step.name === "scan" && <form className="form" onSubmit={(event) => void submit(event)}>
        <ol className="steps-list"><li>{t("codeStep1")}</li><li>{t("codeStep2")}</li></ol>
        <QrCode text={step.address} label={t("codeQr")} />
        <p className="field__help">{t("codeByHand")} <code>{step.secret.replace(/(.{4})(?=.)/g, "$1 ")}</code> <a className="link-btn" href={step.address}>{t("codeOpenApp")}</a></p>
        {codeField}
        <div className="form__actions"><button className="btn btn--primary" type="submit" disabled={busy}>{t("codeTurnOn")}</button><button className="btn btn--ghost" type="button" onClick={close}>{t("cancel")}</button></div>
      </form>}
      {step.name === "spare" && <div className="form">
        <p className="note note--warn">{t("spareHelp")}</p>
        <ul className="spare-codes">{step.codes.map((item) => <li key={item}><code>{item}</code></li>)}</ul>
        <div className="form__actions"><button className="btn btn--secondary" type="button" onClick={() => void copy(step.codes.join("\n"))}><Copy size={16} />{t("copy")}</button><button className="btn btn--primary" type="button" onClick={close}>{t("spareSaved")}</button></div>
      </div>}
    </div>
  );
}
