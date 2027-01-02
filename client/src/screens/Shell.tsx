import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { WifiOff } from "lucide-react";
import { LanguageSwitcher, LogoMark, Wordmark } from "@/components/Brand";
import { HelpSheet } from "@/components/HelpSheet";
import { PatientDrawer } from "@/components/PatientDrawer";
import { useTyping } from "@/hooks/useTyping";
import { findDraft, type Draft } from "@/lib/draft";
import { useI18n } from "@/lib/i18n";
import { sendWaiting } from "@/lib/outbox";
import { profileInitials } from "@/lib/profiles";
import type { Patient } from "@/lib/scans";
import { isAdmin, useSession } from "@/lib/session";
import { readFlag, writeSetting } from "@/lib/storage";
import { Analysis, type AnalysisStatus } from "@/screens/Analysis";
import { ClinicScreen } from "@/screens/ClinicScreen";
import { Dashboard } from "@/screens/Dashboard";
import { HistoryScreen } from "@/screens/HistoryScreen";
import { ProfileScreen } from "@/screens/ProfileScreen";
import { SettingsScreen } from "@/screens/SettingsScreen";
import { clinicItem, navItems, type TabKey } from "@/screens/tabs";

const SHOW_DEMO_KEY = "veya_show_demo";

type Place = { tab: TabKey; sheet?: boolean };

const placeNow = (): Place | null => (window.history.state as { veya?: Place } | null)?.veya ?? null;

const remember = (place: Place, how: "pushState" | "replaceState") => window.history[how]({ ...window.history.state, veya: place }, "");

const SEND_EVERY_MS = 30_000;

function useOnline() {
  const [online, setOnline] = useState(() => navigator.onLine !== false);
  useEffect(() => {
    const look = () => setOnline(navigator.onLine !== false);
    window.addEventListener("online", look); window.addEventListener("offline", look);
    return () => { window.removeEventListener("online", look); window.removeEventListener("offline", look); };
  }, []);
  return online;
}

/** The signed-in part of the app: the menu and the screens. A new session gets a new Shell. */
export function Shell() {
  const { t } = useI18n();
  const { session, leave } = useSession();
  const [activeTab, setActiveTab] = useState<TabKey>("dashboard");
  const [drawerPatient, setDrawerPatient] = useState<Patient | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [showDemo, setShowDemo] = useState(() => readFlag(SHOW_DEMO_KEY, true));
  const [analysis, setAnalysis] = useState<{ open: boolean; key: number; draft: Draft | null }>({ open: false, key: 0, draft: null });
  const analysisStatus = useRef<AnalysisStatus>("idle");
  const reportStatus = useCallback((status: AnalysisStatus) => { analysisStatus.current = status; }, []);
  const typing = useTyping();
  const online = useOnline();
  const pressedNav = useRef<TabKey | null>(null);

  // An analysis that a page reload interrupted goes on with the same patient and photo.
  useEffect(() => {
    if (session.mode !== "demo") return;
    let alive = true;
    void findDraft(session.id).then((draft) => { if (alive && draft) { setAnalysis((now) => (now.open ? now : { open: true, key: now.key + 1, draft })); setActiveTab((tab) => (tab === "dashboard" ? "analysis" : tab)); } });
    return () => { alive = false; };
  }, []);
  // Whatever could not be sent yet goes out as soon as there is a connection.
  useEffect(() => {
    if (session.mode !== "clinic") return;
    const send = () => void sendWaiting(session).catch(() => undefined);
    send();
    const timer = setInterval(send, SEND_EVERY_MS);
    window.addEventListener("online", send);
    return () => { clearInterval(timer); window.removeEventListener("online", send); };
  }, [session]);
  useEffect(() => { window.scrollTo({ top: 0 }); }, [activeTab]);

  const changeShowDemo = (value: boolean) => { setShowDemo(value); writeSetting(SHOW_DEMO_KEY, value ? "1" : "0"); };
  // Screens and side sheets are entries of the browser history, so the phone's "back" returns to the previous screen instead of leaving the site.
  const showTab = useCallback((tab: TabKey) => { if (tab === "analysis") setAnalysis((now) => ({ ...now, open: true })); setActiveTab(tab); }, []);
  const openTab = (tab: TabKey) => { if (tab !== activeTab) remember({ tab }, placeNow()?.sheet ? "replaceState" : "pushState"); showTab(tab); };
  const openPatient = (patient: Patient) => { remember({ tab: activeTab, sheet: true }, "pushState"); setDrawerPatient(patient); };
  const openHelp = () => { remember({ tab: activeTab, sheet: true }, "pushState"); setHelpOpen(true); };
  const closeSheet = useCallback(() => { setDrawerPatient(null); setHelpOpen(false); if (placeNow()?.sheet) window.history.back(); }, []);
  useEffect(() => {
    remember({ tab: "dashboard" }, "replaceState");
    const onBack = () => { setDrawerPatient(null); setHelpOpen(false); showTab(placeNow()?.tab ?? "dashboard"); };
    window.addEventListener("popstate", onBack);
    return () => window.removeEventListener("popstate", onBack);
  }, [showTab]);
  // "Start new screening" gives an empty form, but never throws away a running, failed or unsaved analysis.
  const startScreening = () => {
    const keep = analysis.open && (analysisStatus.current === "busy" || analysisStatus.current === "attention");
    if (!keep) setAnalysis((now) => ({ open: true, key: now.key + 1, draft: null }));
    setHelpOpen(false);
    openTab("analysis");
  };
  /** A menu item opens only when the finger also came down on it, not when the page moved under a tap meant for something else. */
  const pressNav = (tab: TabKey, event: MouseEvent) => {
    const byPointer = event.detail > 0; // 0: the keyboard or a screen reader
    const meant = !byPointer || pressedNav.current === tab;
    pressedNav.current = null;
    if (meant) openTab(tab);
  };
  const initials = profileInitials(session.name);
  const demo = session.mode === "demo";

  const sideItems = [...navItems.filter((item) => item.key !== "profile"), ...(isAdmin(session) ? [clinicItem] : [])];
  const navButton = (item: (typeof navItems)[number]) => { const Icon = item.icon; const active = activeTab === item.key; return <button key={item.key} data-nav={item.key} className={active ? "is-active" : ""} aria-current={active ? "page" : undefined} onPointerDown={() => { pressedNav.current = item.key; }} onClick={(event) => pressNav(item.key, event)}><Icon size={21} strokeWidth={active ? 2.2 : 1.8} aria-hidden="true" /><span>{t(item.label)}</span></button>; };
  return (
    <div className={`shell${typing ? " is-typing" : ""}`}>
      <a className="skip" href="#main">{t("skip")}</a>
      <aside className="sidebar">
        <div className="brand"><LogoMark /><div><strong><Wordmark /></strong><span>{t("ophthalmic")}</span></div></div>
        <nav className="sidebar__nav" aria-label={t("mainNav")}>{sideItems.map(navButton)}</nav>
        <div className="sidebar__foot">
          <LanguageSwitcher />
          <button className={`user-chip${activeTab === "profile" ? " is-active" : ""}`} data-nav="profile" onClick={() => openTab("profile")}><span className="avatar">{initials}</span><span className="user-chip__text"><strong>{session.name}{demo && <span className="tag tag--demo">{t("demo")}</span>}</strong><span>{session.hospital}</span></span></button>
        </div>
      </aside>
      <header className="appbar">
        <div className="brand brand--compact"><LogoMark /><strong><Wordmark /></strong></div>
        <div className="appbar__end">{demo && <span className="tag tag--demo">{t("demo")}</span>}<LanguageSwitcher /><button className="avatar" onClick={() => openTab("profile")} aria-label={t("profile")}>{initials}</button></div>
      </header>
      <main className="main" id="main" tabIndex={-1}>
        {!online && session.mode === "clinic" && <p className="note note--warn offline-note" role="status"><WifiOff size={18} />{t("offlineNow")}</p>}
        {activeTab === "dashboard" && <Dashboard showDemo={showDemo} onStart={startScreening} onTab={openTab} onSelect={openPatient} onHelp={openHelp} />}
        {analysis.open && <div hidden={activeTab !== "analysis"}><Analysis key={analysis.key} active={activeTab === "analysis"} draft={analysis.draft} onStatus={reportStatus} onBack={() => openTab("dashboard")} onOpenHistory={() => openTab("history")} /></div>}
        {activeTab === "history" && <HistoryScreen showDemo={showDemo} onSelect={openPatient} />}
        {activeTab === "settings" && <SettingsScreen onTab={openTab} onHelp={openHelp} showDemo={showDemo} onShowDemo={changeShowDemo} onLogout={leave} />}
        {activeTab === "profile" && <ProfileScreen onTab={openTab} onLogout={leave} />}
        {activeTab === "clinic" && isAdmin(session) && <ClinicScreen />}
      </main>
      <nav className="tabbar" aria-label={t("mainNav")}>{navItems.map(navButton)}</nav>
      {drawerPatient && <PatientDrawer patient={drawerPatient} onClose={closeSheet} />}
      {helpOpen && <HelpSheet onClose={closeSheet} onStart={startScreening} />}
    </div>
  );
}
