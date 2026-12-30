import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { LanguageSwitcher, LogoMark, Wordmark } from "@/components/Brand";
import { HelpSheet } from "@/components/HelpSheet";
import { PatientDrawer } from "@/components/PatientDrawer";
import { useTyping } from "@/hooks/useTyping";
import { findDraft, type Draft } from "@/lib/draft";
import { LanguageContext, translate, type Language } from "@/lib/i18n";
import { ACTIVE_PROFILE_KEY, activeProfile, profileInitials, type Profile } from "@/lib/profiles";
import { demoPatients, readSavedScans, type Patient } from "@/lib/scans";
import { readFlag, readSetting, writeSetting } from "@/lib/storage";
import { Analysis, type AnalysisStatus } from "@/screens/Analysis";
import { AuthScreen } from "@/screens/AuthScreen";
import { Dashboard } from "@/screens/Dashboard";
import { HistoryScreen } from "@/screens/HistoryScreen";
import { ProfileScreen } from "@/screens/ProfileScreen";
import { SettingsScreen } from "@/screens/SettingsScreen";
import { navItems, type TabKey } from "@/screens/tabs";

const SHOW_DEMO_KEY = "veya_show_demo";

type Place = { tab: TabKey; sheet?: boolean };

const placeNow = (): Place | null => (window.history.state as { veya?: Place } | null)?.veya ?? null;

const remember = (place: Place, how: "pushState" | "replaceState") => window.history[how]({ ...window.history.state, veya: place }, "");

export default function Home() {
  const [profile, setProfile] = useState<Profile | null>(() => activeProfile());
  const [language, setLanguage] = useState<Language>(() => { const saved = readSetting("veya_language"); return saved === "ru" || saved === "kk" || saved === "en" ? saved : "en"; });
  const [activeTab, setActiveTab] = useState<TabKey>("dashboard");
  const [drawerPatient, setDrawerPatient] = useState<Patient | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [showDemo, setShowDemo] = useState(() => readFlag(SHOW_DEMO_KEY, true));
  const [savedScans, setSavedScans] = useState<Patient[]>(() => readSavedScans());
  const [, setProfileVersion] = useState(0);
  const [analysis, setAnalysis] = useState<{ open: boolean; key: number; draft: Draft | null }>({ open: false, key: 0, draft: null });
  const analysisStatus = useRef<AnalysisStatus>("idle");
  const reportStatus = useCallback((status: AnalysisStatus) => { analysisStatus.current = status; }, []);
  const [demo] = useState(demoPatients);
  const typing = useTyping();
  const pressedNav = useRef<TabKey | null>(null);
  const t = (key: string) => translate(language, key);

  useEffect(() => { const refresh = () => { setSavedScans(readSavedScans()); setProfileVersion((v) => v + 1); }; refresh(); window.addEventListener("veya-history-updated", refresh); window.addEventListener("storage", refresh); return () => { window.removeEventListener("veya-history-updated", refresh); window.removeEventListener("storage", refresh); }; }, [profile?.id]);
  // An analysis that a page reload interrupted goes on with the same patient and photo.
  useEffect(() => {
    if (!profile) return;
    let alive = true;
    void findDraft(profile.id).then((draft) => { if (alive && draft) { setAnalysis((now) => (now.open ? now : { open: true, key: now.key + 1, draft })); setActiveTab((tab) => (tab === "dashboard" ? "analysis" : tab)); } });
    return () => { alive = false; };
  }, [profile?.id]);
  useEffect(() => { document.documentElement.lang = language; }, [language]);
  useEffect(() => { window.scrollTo({ top: 0 }); }, [activeTab]);

  const history = useMemo(() => [...savedScans, ...(showDemo ? demo : [])].sort((a, b) => (Date.parse(b.scannedAt || "") || 0) - (Date.parse(a.scannedAt || "") || 0)), [savedScans, showDemo, demo]);
  const changeLanguage = (next: Language) => { setLanguage(next); writeSetting("veya_language", next); };
  const changeShowDemo = (value: boolean) => { setShowDemo(value); writeSetting(SHOW_DEMO_KEY, value ? "1" : "0"); };
  const logout = () => { writeSetting(ACTIVE_PROFILE_KEY, null); setProfile(null); remember({ tab: "dashboard" }, "pushState"); setActiveTab("dashboard"); setAnalysis((now) => ({ open: false, key: now.key + 1, draft: null })); };
  // Screens and side sheets are entries of the browser history, so the phone's "back" returns to the previous screen instead of leaving the site.
  const showTab = useCallback((tab: TabKey) => { if (tab === "analysis") setAnalysis((now) => ({ ...now, open: true })); setActiveTab(tab); }, []);
  const openTab = (tab: TabKey) => { if (tab !== activeTab) remember({ tab }, placeNow()?.sheet ? "replaceState" : "pushState"); showTab(tab); };
  const openPatient = (patient: Patient) => { remember({ tab: activeTab, sheet: true }, "pushState"); setDrawerPatient(patient); };
  const openHelp = () => { remember({ tab: activeTab, sheet: true }, "pushState"); setHelpOpen(true); };
  const closeSheet = useCallback(() => { setDrawerPatient(null); setHelpOpen(false); if (placeNow()?.sheet) window.history.back(); }, []);
  useEffect(() => {
    if (!placeNow()) remember({ tab: "dashboard" }, "replaceState");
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
  const current = activeProfile() || profile;
  const initials = profileInitials(current?.name || "Dr");

  if (!profile) return <LanguageContext.Provider value={{ language, setLanguage: changeLanguage, t }}><AuthScreen onAuthenticated={setProfile} /></LanguageContext.Provider>;
  const navButton = (item: (typeof navItems)[number]) => { const Icon = item.icon; const active = activeTab === item.key; return <button key={item.key} data-nav={item.key} className={active ? "is-active" : ""} aria-current={active ? "page" : undefined} onPointerDown={() => { pressedNav.current = item.key; }} onClick={(event) => pressNav(item.key, event)}><Icon size={21} strokeWidth={active ? 2.2 : 1.8} aria-hidden="true" /><span>{t(item.label)}</span></button>; };
  return (
    <LanguageContext.Provider value={{ language, setLanguage: changeLanguage, t }}>
      <div className={`shell${typing ? " is-typing" : ""}`}>
        <a className="skip" href="#main">{t("skip")}</a>
        <aside className="sidebar">
          <div className="brand"><LogoMark /><div><strong><Wordmark /></strong><span>{t("ophthalmic")}</span></div></div>
          <nav className="sidebar__nav" aria-label={t("mainNav")}>{navItems.filter((item) => item.key !== "profile").map(navButton)}</nav>
          <div className="sidebar__foot">
            <LanguageSwitcher />
            <button className={`user-chip${activeTab === "profile" ? " is-active" : ""}`} data-nav="profile" onClick={() => openTab("profile")}><span className="avatar">{initials}</span><span className="user-chip__text"><strong>{current?.name}</strong><span>{current?.hospital}</span></span></button>
          </div>
        </aside>
        <header className="appbar">
          <div className="brand brand--compact"><LogoMark /><strong><Wordmark /></strong></div>
          <div className="appbar__end"><LanguageSwitcher /><button className="avatar" onClick={() => openTab("profile")} aria-label={t("profile")}>{initials}</button></div>
        </header>
        <main className="main" id="main" tabIndex={-1}>
          {activeTab === "dashboard" && <Dashboard history={history} onStart={startScreening} onTab={openTab} onSelect={openPatient} onHelp={openHelp} />}
          {analysis.open && <div hidden={activeTab !== "analysis"}><Analysis key={analysis.key} active={activeTab === "analysis"} draft={analysis.draft} onStatus={reportStatus} onBack={() => openTab("dashboard")} onOpenHistory={() => openTab("history")} /></div>}
          {activeTab === "history" && <HistoryScreen history={history} onSelect={openPatient} />}
          {activeTab === "settings" && <SettingsScreen onTab={openTab} onHelp={openHelp} showDemo={showDemo} onShowDemo={changeShowDemo} onLogout={logout} />}
          {activeTab === "profile" && <ProfileScreen key={profile.id} onLogout={logout} />}
        </main>
        <nav className="tabbar" aria-label={t("mainNav")}>{navItems.map(navButton)}</nav>
        {drawerPatient && <PatientDrawer patient={drawerPatient} onClose={closeSheet} />}
        {helpOpen && <HelpSheet onClose={closeSheet} onStart={startScreening} />}
      </div>
    </LanguageContext.Provider>
  );
}
