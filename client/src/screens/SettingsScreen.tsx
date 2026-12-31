import { useState, type ReactNode } from "react";
import { ChevronRight, CircleHelp, FolderUp, Loader2, LogOut, PlugZap, ShieldCheck, Trash2, UsersRound, Wifi } from "lucide-react";
import { toast } from "sonner";
import { DEFAULT_INFERENCE_ENDPOINT, isUsableEndpoint, readInferenceEndpoint, saveInferenceEndpoint } from "@/lib/endpoint";
import { useI18n } from "@/lib/i18n";
import { serverAnswers } from "@/lib/inference";
import { findOldHistory, moveOldHistory, type OldHistory } from "@/lib/oldHistory";
import { profileInitials } from "@/lib/profiles";
import { notifyHistory, writeScans } from "@/lib/scans";
import { useSession } from "@/lib/session";
import type { TabKey } from "@/screens/tabs";

function SettingRow({ icon, title, detail, children, tone = "green" }: { icon: ReactNode; title: string; detail?: ReactNode; children?: ReactNode; tone?: string }) {
  return <div className="setting"><span className={`setting__icon setting__icon--${tone}`}>{icon}</span><div className="setting__text"><strong>{title}</strong>{detail && <span>{detail}</span>}</div>{children && <div className="setting__control">{children}</div>}</div>;
}

function Switch({ checked, onChange, label }: { checked: boolean; onChange: () => void; label: string }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} className={`switch${checked ? " is-on" : ""}`} onClick={onChange}><span /></button>;
}

/** The demo sends its photos to the AI by itself. In a clinic the server does it, and there is nothing to set up here. */
function AiServer() {
  const { t } = useI18n();
  const [endpoint, setEndpoint] = useState(() => readInferenceEndpoint());
  const [saved, setSaved] = useState(true);
  const [connection, setConnection] = useState<"unknown" | "testing" | "online" | "offline">("unknown");
  const commitEndpoint = () => {
    if (saved) return;
    setSaved(true);
    const typed = endpoint.trim();
    if (typed && typed !== DEFAULT_INFERENCE_ENDPOINT && !isUsableEndpoint(typed)) { setEndpoint(readInferenceEndpoint()); toast.error(t("endpointInvalid")); return; }
    setEndpoint(saveInferenceEndpoint(typed));
    setConnection("unknown");
    toast.success(t("settingsSaved"));
  };
  const testConnection = async () => {
    commitEndpoint();
    setConnection("testing");
    const answers = await serverAnswers(readInferenceEndpoint());
    setConnection(answers ? "online" : "offline");
    if (answers) toast.success(t("reachable")); else toast.error(t("unreachable"));
  };
  const statusLabel = connection === "online" ? t("statusOnline") : connection === "offline" ? t("statusOffline") : connection === "testing" ? t("testing") : t("statusUnknown");
  return (
    <section className="group">
      <div className="group__head"><h2>{t("secAi")}</h2><span className={`status status--${connection}`}><span />{statusLabel}</span></div>
      <div className="group__body">
        <label className="field field--inset"><span className="field__label">{t("endpoint")}</span><span className="input-icon"><Wifi size={17} aria-hidden="true" /><input value={endpoint} inputMode="url" spellCheck={false} onChange={(e) => { setEndpoint(e.target.value); setSaved(false); }} onBlur={commitEndpoint} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} /></span><span className="field__help">{t("endpointHelp")}</span></label>
        <SettingRow icon={<PlugZap size={18} />} title={t("testConnection")} detail={t("connectionHelp")}><button className="btn btn--secondary btn--sm" onClick={() => void testConnection()} disabled={connection === "testing"}>{connection === "testing" ? <Loader2 size={16} className="spin" /> : null}{t("check")}</button></SettingRow>
      </div>
    </section>
  );
}

function OldHistoryRow({ owner, name, count, onMoved }: OldHistory & { onMoved: () => void }) {
  const { language, t } = useI18n();
  const [busy, setBusy] = useState(false);
  const move = async () => {
    setBusy(true);
    const { moved, left } = await moveOldHistory(owner, language);
    setBusy(false);
    (left ? toast.warning : toast.success)(t("moved").replace("{n}", String(moved)).replace("{left}", String(left)));
    onMoved();
  };
  return <SettingRow icon={<FolderUp size={18} />} title={t("oldHistory").replace("{name}", name)} detail={t("oldHistoryHelp").replace("{n}", String(count))}><button className="btn btn--secondary btn--sm" onClick={() => void move()} disabled={busy}>{busy && <Loader2 size={16} className="spin" />}{t("move")}</button></SettingRow>;
}

export function SettingsScreen({ onTab, onHelp, showDemo, onShowDemo, onLogout }: { onTab: (tab: TabKey) => void; onHelp: () => void; showDemo: boolean; onShowDemo: (value: boolean) => void; onLogout: () => void }) {
  const { t } = useI18n();
  const { session } = useSession();
  const clinic = session.mode === "clinic";
  const [oldHistory, setOldHistory] = useState(() => (clinic ? findOldHistory() : []));
  const clearHistory = () => { if (!window.confirm(t("clearHistoryConfirm"))) return; writeScans([]); notifyHistory(); toast.success(t("historyCleared")); };
  return (
    <div className="page page--narrow">
      <header className="page-head page-head--row"><div><h1>{t("settingsTitle")}</h1></div><button className="btn btn--secondary btn--sm" onClick={onHelp}><CircleHelp size={17} />{t("help")}</button></header>

      {!clinic && <AiServer />}

      <section className="group">
        <div className="group__head"><h2>{t("secClinic")}</h2></div>
        <div className="group__body">
          <button className="setting setting--link" onClick={() => onTab("profile")}><span className="avatar avatar--md">{profileInitials(session.name)}</span><span className="setting__text"><strong>{session.hospital || "—"}</strong><span>{[session.name, session.email].filter(Boolean).join(", ")}</span></span><span className="setting__control"><span className="link-btn">{t("edit")}<ChevronRight size={16} /></span></span></button>
        </div>
      </section>

      {!clinic && <section className="group">
        <div className="group__head"><h2>{t("secData")}</h2></div>
        <div className="group__body">
          <SettingRow icon={<UsersRound size={18} />} tone="violet" title={t("showDemo")} detail={t("showDemoHelp")}><Switch checked={showDemo} onChange={() => onShowDemo(!showDemo)} label={t("showDemo")} /></SettingRow>
          <SettingRow icon={<Trash2 size={18} />} tone="red" title={t("clearHistory")} detail={t("clearHistoryHelp")}><button className="btn btn--danger btn--sm" onClick={clearHistory}>{t("clearBtn")}</button></SettingRow>
        </div>
      </section>}
      {oldHistory.length > 0 && <section className="group">
        <div className="group__head"><h2>{t("secData")}</h2></div>
        <div className="group__body">{oldHistory.map((item) => <OldHistoryRow key={item.owner} {...item} onMoved={() => setOldHistory(findOldHistory())} />)}</div>
      </section>}

      <footer className="page-foot"><span><ShieldCheck size={16} />{t(clinic ? "clinicHistory" : "historyStored")}</span><button className="btn btn--ghost btn--sm" onClick={onLogout}><LogOut size={16} />{t(clinic ? "logout" : "leaveDemo")}</button></footer>
    </div>
  );
}
