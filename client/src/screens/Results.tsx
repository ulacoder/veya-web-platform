import { AlertCircle, CircleCheck, Download, EyeOff, History, Loader2, Plus, ScanEye, ShieldCheck, TriangleAlert } from "lucide-react";
import { ExplanationCard, RecommendationCard } from "@/components/Explanation";
import { MetricsCard } from "@/components/MetricsCard";
import { FundusThumb } from "@/components/PatientRow";
import { ReviewCard } from "@/components/ReviewCard";
import { useReportExport } from "@/hooks/useReportExport";
import { interpret } from "@/lib/clinical";
import { useI18n } from "@/lib/i18n";
import { scanWhen, type Patient } from "@/lib/scans";
import { isMedic, useSession } from "@/lib/session";

type Actions = { scan: Patient; onSecondEye: () => void; onRestart: () => void; onOpenHistory: () => void };

function PatientCard({ scan }: { scan: Patient }) {
  const { language, t } = useI18n();
  return (
    <div className="panel patient-card">
      <FundusThumb variant={scan.thumb} image={scan.image} />
      <div><strong>{scan.name}</strong><span className="patient-card__meta"><span>{scan.id}</span>{scan.age && <span>{t("ageYears").replace("{value}", scan.age)}</span>}<span>{scanWhen(scan, language, t)}</span>{scan.latencyMs && <span>{t("analysisTimeLabel").replace("{value}", (scan.latencyMs / 1000).toFixed(1))}</span>}</span></div>
    </div>
  );
}

function NextSteps({ scan, onSecondEye, onRestart, onOpenHistory }: Actions) {
  const { t } = useI18n();
  return <>
    <button className="btn btn--secondary btn--block" onClick={onSecondEye}><ScanEye size={18} />{t(scan.eye === "OS" ? "secondEyeOD" : "secondEyeOS")}</button>
    <button className="btn btn--secondary btn--block" onClick={onOpenHistory}><History size={18} />{t("openHistory")}</button>
    <button className="btn btn--ghost btn--block" onClick={onRestart}><Plus size={18} />{t("another")}</button>
  </>;
}

/** Comparison mode: the AI has answered, and its answer waits for the doctor's. */
export function HiddenResult({ onReviewed, ...actions }: Actions & { onReviewed: () => void }) {
  const { t } = useI18n();
  const { session } = useSession();
  const { scan } = actions;
  const medic = isMedic(session);
  return (
    <section className="results-section">
      <p className="note" role="status"><EyeOff size={18} /><span><strong>{t("st_hidden")}.</strong> {t(medic ? "hiddenHelpDoctor" : "hiddenHelpNurse")}</span></p>
      {scan.retake && <p className="note note--warn"><AlertCircle size={18} />{t("photoWarning")}</p>}
      <div className="results-grid">
        <div className="results-main">
          <PatientCard scan={scan} />
          {scan.photo && <a className="sheet-photo" href={scan.photo} target="_blank" rel="noopener"><img className="sheet-image" src={scan.photo} alt={t("uploadedPreview")} /><span>{t("openPhoto")}</span></a>}
        </div>
        <aside className="results-side">
          {medic && <ReviewCard screeningId={scan.recordId!} reviews={[]} onSaved={onReviewed} />}
          <div className="stack"><NextSteps {...actions} /></div>
        </aside>
      </div>
    </section>
  );
}

export function Results({ unsaved, ...actions }: Actions & { unsaved: boolean }) {
  const { t } = useI18n();
  const { scan } = actions;
  const analysis = interpret(scan.result, t);
  const { exporting, exportReport } = useReportExport();
  return (
    <section className="results-section">
      <div className={`verdict verdict--${analysis.highRisk ? "risk" : "ok"}`} role="status">
        <span className="verdict__icon">{analysis.highRisk ? <TriangleAlert size={24} /> : <CircleCheck size={24} />}</span>
        <div><p className="verdict__kicker">{t("resultFor")}, {scan.eye === "OS" ? t("leftEye").toLowerCase() : t("rightEye").toLowerCase()}</p><h2>{analysis.statusTitle}</h2><p>{scan.recommendations ? `${scan.recommendations.headline} — ${scan.recommendations.timeframe}.` : analysis.statusDetail}</p></div>
      </div>
      {unsaved && <p className="note note--error" role="alert"><AlertCircle size={18} />{t("notSaved")}</p>}
      {scan.retake && <p className="note note--warn"><AlertCircle size={18} />{t("photoWarning")}</p>}
      <div className="results-grid">
        <div className="results-main">
          <PatientCard scan={scan} />
          <MetricsCard result={scan.result} live />
          {scan.video && <div className="panel video-note"><strong>{t("videoResultTitle")}</strong><p>{t("videoResultNote").replaceAll("{n}", String(scan.video.frames)).replace("{dr}", String(scan.video.agreement.dr ?? "—")).replace("{gl}", String(scan.video.agreement.glaucoma ?? "—")).replace("{cat}", String(scan.video.agreement.cataract ?? "—"))}</p>{Boolean(scan.video.raised?.length) && <p>{t("videoRaised").replace("{list}", scan.video.raised!.map((key) => t(`${key}Name`).toLowerCase()).join(", "))}</p>}</div>}
          {scan.explanation && <ExplanationCard explanation={scan.explanation} image={scan.image} t={t} />}
        </div>
        <aside className="results-side">
          {scan.recommendations
            ? <RecommendationCard rec={scan.recommendations} t={t} />
            : <div className={`panel rec rec--${analysis.highRisk ? "risk" : "ok"}`}><h3>{t("recTitle")}</h3><strong>{analysis.recommendationTitle}</strong><p>{analysis.recommendationDetail}</p></div>}
          <div className="stack">
            <button className="btn btn--primary btn--block" onClick={() => void exportReport(scan)} disabled={exporting}>{exporting ? <Loader2 size={18} className="spin" /> : <Download size={18} />}{exporting ? t("exporting") : t("exportReport")}</button>
            <NextSteps {...actions} />
          </div>
          <p className="fine-print"><ShieldCheck size={15} />{t("helpDisclaimer")}</p>
        </aside>
      </div>
    </section>
  );
}
