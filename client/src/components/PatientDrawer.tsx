import { AlertCircle, CircleCheck, Download, Loader2, Trash2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { ExplanationCard, RecommendationCard } from "@/components/Explanation";
import { MetricsCard } from "@/components/MetricsCard";
import { FundusThumb } from "@/components/PatientRow";
import { Sheet } from "@/components/Sheet";
import { useReportExport } from "@/hooks/useReportExport";
import { interpret, scoreText } from "@/lib/clinical";
import { useI18n } from "@/lib/i18n";
import { deleteScan, scanWhen, type Patient } from "@/lib/scans";

export function PatientDrawer({ patient, onClose }: { patient: Patient; onClose: () => void }) {
  const { language, t } = useI18n();
  const { exporting, exportReport } = useReportExport();
  const analysis = interpret(patient.result, t);
  const remove = () => {
    if (!window.confirm(t("deleteOneConfirm"))) return;
    if (deleteScan(patient)) { toast.success(t("deleted")); onClose(); } else toast.error(t("deleteFailed"));
  };
  const high = patient.risk === "High risk";
  return (
    <Sheet label={t("screeningDetail")} onClose={onClose} className="sheet--patient">
      <div className="sheet-patient">
        <FundusThumb variant={patient.thumb} image={patient.image} />
        <div><h2>{patient.name}{patient.source === "demo" && <span className="tag tag--demo">{t("demo")}</span>}</h2><p className="sheet-patient__meta"><span>{patient.id}</span><span>{scanWhen(patient, language, t)}</span>{patient.age && <span>{t("ageYears").replace("{value}", patient.age)}</span>}</p></div>
      </div>
      {patient.image && <img className="sheet-image" src={patient.image} alt={t("uploadedPreview")} />}
      <div className={`verdict verdict--compact verdict--${high ? "risk" : "ok"}`}>
        <span className="verdict__icon">{high ? <TriangleAlert size={20} /> : <CircleCheck size={20} />}</span>
        <div><h3>{analysis.hasResult ? analysis.statusTitle : high ? t("highRiskFilter") : t("normalFilter")}</h3>{analysis.hasResult && <p>{patient.recommendations ? `${patient.recommendations.headline} — ${patient.recommendations.timeframe}.` : analysis.statusDetail}</p>}</div>
      </div>
      {patient.retake && <p className="note note--warn"><AlertCircle size={18} />{t("photoWarning")}</p>}
      <dl className="facts">
        <div><dt>{t("eye")}</dt><dd>{patient.eye}, {patient.eye === "OS" ? t("left").toLowerCase() : t("right").toLowerCase()}</dd></div>
        <div><dt>{t("confidence")}</dt><dd>{scoreText(patient, t)}</dd></div>
        <div><dt>{t("latency")}</dt><dd>{patient.latencyMs ? `${(patient.latencyMs / 1000).toFixed(1)} ${t("sec")}` : "—"}</dd></div>
      </dl>
      {analysis.hasResult ? <MetricsCard result={patient.result} live={patient.source === "live"} /> : <p className="note">{t("noDetailStored")}</p>}
      {patient.explanation && <ExplanationCard explanation={patient.explanation} image={patient.image} t={t} />}
      {patient.notes && <section className="sheet-section"><h3>{t("notesLabel")}</h3><p className="prose">{patient.notes}</p></section>}
      {patient.recommendations
        ? <RecommendationCard rec={patient.recommendations} t={t} />
        : <section className={`panel rec rec--${high ? "risk" : "ok"}`}><h3>{t("recTitle")}</h3><strong>{high ? t("followup") : t("routine")}</strong><p>{high ? t("reviewContext") : t("routineDetail")}</p></section>}
      <div className="sheet-actions">
        <button className="btn btn--primary btn--block" onClick={() => void exportReport(patient)} disabled={exporting}>{exporting ? <Loader2 size={18} className="spin" /> : <Download size={18} />}{exporting ? t("exporting") : t("exportReport")}</button>
        {patient.source === "live" && <button className="btn btn--ghost-danger btn--block" onClick={remove}><Trash2 size={17} />{t("deleteOne")}</button>}
      </div>
    </Sheet>
  );
}
