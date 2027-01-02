import { useEffect, useState } from "react";
import { ChevronRight, CircleHelp, ScanEye } from "lucide-react";
import { FundusArt } from "@/components/FundusArt";
import { PatientRow } from "@/components/PatientRow";
import { useHistory, useStats } from "@/hooks/useHistory";
import { api } from "@/lib/api";
import { readInferenceEndpoint } from "@/lib/endpoint";
import { localeFor, useI18n, type Language } from "@/lib/i18n";
import { serverAnswers } from "@/lib/inference";
import { scanKey, type Patient } from "@/lib/scans";
import { useSession } from "@/lib/session";
import type { TabKey } from "@/screens/tabs";

function formatToday(language: Language) {
  const today = new Date();
  if (language === "kk") {
    const weekdays = ["жексенбі", "дүйсенбі", "сейсенбі", "сәрсенбі", "бейсенбі", "жұма", "сенбі"];
    const months = ["қаңтар", "ақпан", "наурыз", "сәуір", "мамыр", "маусым", "шілде", "тамыз", "қыркүйек", "қазан", "қараша", "желтоқсан"];
    return `${today.getDate()} ${months[today.getMonth()]}, ${weekdays[today.getDay()]}`;
  }
  return new Intl.DateTimeFormat(localeFor(language), { weekday: "long", day: "numeric", month: "long" }).format(today);
}

function greetingKey() {
  const hour = new Date().getHours();
  return hour < 5 ? "greetNight" : hour < 12 ? "greetMorning" : hour < 18 ? "greetAfternoon" : hour < 23 ? "greetEvening" : "greetNight";
}

type AiState = "checking" | "ready" | "down";

/** Asks the AI server whether it is there. Opening the dashboard also wakes a sleeping server up before the first photo. */
function useAiState(): AiState {
  const { session } = useSession();
  const [state, setState] = useState<AiState>("checking");
  useEffect(() => {
    const controller = new AbortController();
    const answers = session.mode === "clinic" ? api<{ ready: boolean }>("GET", "/ai").then(({ ready }) => ready, () => false) : serverAnswers(readInferenceEndpoint(), controller.signal);
    void answers.then((answers) => { if (!controller.signal.aborted) setState(answers ? "ready" : "down"); });
    return () => controller.abort();
  }, []);
  return state;
}

export function Dashboard({ showDemo, onStart, onTab, onSelect, onHelp }: { showDemo: boolean; onStart: () => void; onTab: (tab: TabKey) => void; onSelect: (patient: Patient) => void; onHelp: () => void }) {
  const { language, t } = useI18n();
  const { session } = useSession();
  const { items: history } = useHistory(undefined, showDemo);
  const stats = useStats(showDemo);
  const ai = useAiState();
  const delta = stats.todayCount - stats.yesterdayCount;
  const signed = (value: number) => `${value > 0 ? "+" : ""}${value}`;
  const firstName = session.name.trim().split(/\s+/)[0] || "Doctor";
  const conditions = [
    { key: "dr", label: t("retinopathy"), count: stats.dr },
    { key: "glaucoma", label: t("glaucoma"), count: stats.glaucoma },
    { key: "cataract", label: t("cataract"), count: stats.cataract },
  ];
  return (
    <div className="page page--dash">
      <header className="page-head">
        <p className="page-head__kicker">{formatToday(language)}</p>
        <h1>{t(greetingKey())}, {firstName}</h1>
        {session.hospital && <p className="page-head__sub">{session.hospital}</p>}
      </header>

      <section className="hero" aria-labelledby="hero-title">
        <div className="hero__copy">
          <h2 id="hero-title">{t("heroTitle")}</h2>
          <p>{t("heroDescription")}</p>
          <div className="hero__actions">
            <button className="btn btn--lime" onClick={onStart}><ScanEye size={19} />{t("start")}</button>
            <button className="btn btn--on-dark" onClick={onHelp}>{t("howItWorks")}</button>
          </div>
          <ul className="hero__status">
            <li role="status"><span className={`pulse pulse--${ai}`} />{t(ai === "ready" ? "aiReady" : ai === "down" ? "aiDown" : "aiChecking")}</li>
          </ul>
        </div>
        <div className="hero__scope" aria-hidden="true"><FundusArt className="hero__fundus" /><span className="hero__aperture" /></div>
      </section>

      <section className="kpis" aria-label={t("practicePulse")}>
        <div className="kpi"><span className="kpi__label">{t("screeningsToday")}</span><strong className="kpi__value">{stats.todayCount}</strong><span className="kpi__meta">{t("vsYesterday").replace("{value}", signed(delta))}</span></div>
        <div className="kpi kpi--risk"><span className="kpi__label">{t("highRiskDetected")}</span><strong className="kpi__value">{stats.highRisk}</strong><span className="kpi__meta">{t("needsFollowup")}</span></div>
        <div className="kpi"><span className="kpi__label">{t("avgLatency")}</span><strong className="kpi__value">{stats.averageMs === null ? "—" : <>{(stats.averageMs / 1000).toFixed(1)}<small> {t("sec")}</small></>}</strong><span className="kpi__meta">{t(stats.averageMs === null ? "noData" : "last30")}</span></div>
      </section>

      <div className="dash-grid">
        <section className="panel">
          <div className="panel__head"><h2>{t("latestScreenings")}</h2><button className="link-btn" onClick={() => onTab("history")}>{t("viewHistory")}<ChevronRight size={16} /></button></div>
          {history.length ? <div className="list">{history.slice(0, 5).map((patient) => <PatientRow key={`${patient.source}-${scanKey(patient)}`} patient={patient} onClick={() => onSelect(patient)} />)}</div> : <div className="empty"><FundusArt className="empty__art" /><strong>{t("resultsEmpty")}</strong><span>{t("resultsEmptyHint")}</span><button className="btn btn--primary" onClick={onStart}>{t("start")}</button></div>}
        </section>
        <section className="panel panel--conditions">
          <div className="panel__head"><h2>{t("conditionsTitle")}</h2></div>
          <p className="panel__hint">{t("conditionsHint")}</p>
          <ul className="conditions">
            {conditions.map((item) => <li key={item.key}><span className={`cond-dot cond-dot--${item.key}`} /><span className="conditions__name">{item.label}</span><span className="conditions__count">{t("casesCount").replace("{n}", String(item.count)).replace("{total}", String(stats.total))}</span><span className="conditions__bar"><span className={`fill fill--${item.key}`} style={{ width: `${stats.total ? (item.count / stats.total) * 100 : 0}%` }} /></span></li>)}
          </ul>
          <button className="link-btn" onClick={onHelp}><CircleHelp size={16} />{t("howItWorks")}</button>
        </section>
      </div>
    </div>
  );
}
