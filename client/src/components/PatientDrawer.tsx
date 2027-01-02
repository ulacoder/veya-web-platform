import { useCallback, useEffect, useState } from "react";
import { AlertCircle, CircleCheck, Download, EyeOff, Info, Loader2, RotateCcw, Trash2, TriangleAlert, UserX } from "lucide-react";
import { toast } from "sonner";
import { ExplanationCard, RecommendationCard } from "@/components/Explanation";
import { MetricsCard } from "@/components/MetricsCard";
import { FundusThumb, unfinished } from "@/components/PatientRow";
import { ReviewCard } from "@/components/ReviewCard";
import { Sheet } from "@/components/Sheet";
import { useReportExport } from "@/hooks/useReportExport";
import { api, ApiError } from "@/lib/api";
import { interpret, scoreText } from "@/lib/clinical";
import { fromServer, openScreening, removeScan } from "@/lib/clinicScans";
import { errorText } from "@/lib/errors";
import { useI18n } from "@/lib/i18n";
import { notifyHistory, scanWhen, type Patient } from "@/lib/scans";
import { isAdmin, isMedic, useSession } from "@/lib/session";

/** The list knows only the main facts. The explanation, the advice and the doctors' findings come when a card opens. */
function useFullScan(row: Patient, clinic: boolean) {
  const [scan, setScan] = useState(row);
  const onServer = clinic && row.status !== "waiting" && row.status !== "refused";
  const read = useCallback(() => openScreening(row.recordId!).then((full) => setScan(fromServer(full)), () => undefined), [row.recordId]);
  useEffect(() => { if (onServer) { void read(); void api("POST", `/screenings/${row.recordId}/opened`).catch(() => undefined); } }, [onServer, read]);
  useEffect(() => { if (scan.status !== "queued") return; const timer = setInterval(() => void read(), 4_000); return () => clearInterval(timer); }, [scan.status, read]);
  return { scan, read, onServer };
}

export function PatientDrawer({ patient: row, onClose }: { patient: Patient; onClose: () => void }) {
  const { language, t } = useI18n();
  const { session } = useSession();
  const clinic = session.mode === "clinic";
  const { scan: patient, read, onServer } = useFullScan(row, clinic);
  const { exporting, exportReport } = useReportExport();
  const analysis = interpret(patient.result, t);
  const status = unfinished(patient);
  const remove = async () => {
    if (!window.confirm(t("deleteOneConfirm"))) return;
    if (await removeScan(patient, session)) { toast.success(t("deleted")); onClose(); } else toast.error(t("deleteFailed"));
  };
  // The patient took the consent back.
  const removePatient = async () => {
    if (!window.confirm(t("patientDeleteConfirm").replace("{name}", patient.name))) return;
    try { await api("DELETE", `/patients/${patient.patientId}`); toast.success(t("patientDeleted")); notifyHistory(); onClose(); } catch (error) { toast.error(errorText(error, t)); }
  };
  const analyseAgain = async () => {
    try { await api("POST", `/screenings/${patient.recordId}/analyse`); await read(); notifyHistory(); } catch (error) { toast.error(errorText(error, t)); }
  };
  const high = patient.risk === "High risk";
  const why = status === "hidden" ? t(isMedic(session) ? "hiddenHelpDoctor" : "hiddenHelpNurse") : status === "waiting" ? t("waitingHelp") : status === "queued" ? t("queuedHelp") : status === "failed" ? t("failedHelp")
    : status === "refused" ? errorText(new ApiError(400, patient.problem ?? ""), t) : `${t(`unreadable_${patient.problem ?? "other"}`)} ${t("retakeAdvice")}`;
  return (
    <Sheet label={t("screeningDetail")} onClose={onClose} className="sheet--patient">
      <div className="sheet-patient">
        <FundusThumb variant={patient.thumb} image={patient.image} />
        <div><h2>{patient.name}{patient.source === "demo" && <span className="tag tag--demo">{t("demo")}</span>}</h2><p className="sheet-patient__meta"><span>{patient.id}</span><span>{scanWhen(patient, language, t)}</span>{patient.age && <span>{t("ageYears").replace("{value}", patient.age)}</span>}</p></div>
      </div>
      {patient.image && (patient.photo
        ? <a className="sheet-photo" href={patient.photo} target="_blank" rel="noopener"><img className="sheet-image" src={patient.photo} alt={t("uploadedPreview")} /><span>{t("openPhoto")}</span></a>
        : <img className="sheet-image" src={patient.image} alt={t("uploadedPreview")} />)}
      {status ? <p className={`note${status === "queued" || status === "waiting" || status === "hidden" ? "" : " note--warn"}`} role="status">{status === "queued" ? <Loader2 size={18} className="spin" /> : status === "hidden" ? <EyeOff size={18} /> : <Info size={18} />}<span><strong>{t(`st_${status}`)}.</strong> {why}</span></p> : <>
        <div className={`verdict verdict--compact verdict--${high ? "risk" : "ok"}`}>
          <span className="verdict__icon">{high ? <TriangleAlert size={20} /> : <CircleCheck size={20} />}</span>
          <div><h3>{analysis.hasResult ? analysis.statusTitle : high ? t("highRiskFilter") : t("normalFilter")}</h3>{analysis.hasResult && <p>{patient.recommendations ? `${patient.recommendations.headline} — ${patient.recommendations.timeframe}.` : analysis.statusDetail}</p>}</div>
        </div>
      </>}
      {patient.retake && (!status || status === "hidden") && <p className="note note--warn"><AlertCircle size={18} />{t("photoWarning")}</p>}
      <dl className="facts">
        <div><dt>{t("eye")}</dt><dd>{patient.eye}, {patient.eye === "OS" ? t("left").toLowerCase() : t("right").toLowerCase()}</dd></div>
        {!status && <div><dt>{t("confidence")}</dt><dd>{scoreText(patient, t)}</dd></div>}
        <div><dt>{t("latency")}</dt><dd>{patient.latencyMs ? `${(patient.latencyMs / 1000).toFixed(1)} ${t("sec")}` : "—"}</dd></div>
        {patient.author && <div><dt>{t("madeBy")}</dt><dd>{patient.author}</dd></div>}
      </dl>
      {!status && (analysis.hasResult ? <MetricsCard result={patient.result} live={patient.source === "live"} /> : <p className="note">{t("noDetailStored")}</p>)}
      {patient.explanation && <ExplanationCard key={patient.recordId} explanation={patient.explanation} image={patient.image} t={t} />}
      {patient.notes && <section className="sheet-section"><h3>{t("notesLabel")}</h3><p className="prose">{patient.notes}</p></section>}
      {!status && (patient.recommendations
        ? <RecommendationCard rec={patient.recommendations} t={t} />
        : <section className={`panel rec rec--${high ? "risk" : "ok"}`}><h3>{t("recTitle")}</h3><strong>{high ? t("followup") : t("routine")}</strong><p>{high ? t("reviewContext") : t("routineDetail")}</p></section>)}
      {clinic && patient.reviews && <ReviewCard screeningId={patient.recordId!} reviews={patient.reviews} onSaved={() => { void read(); notifyHistory(); }} />}
      <div className="sheet-actions">
        {status === "failed" && <button className="btn btn--primary btn--block" onClick={() => void analyseAgain()}><RotateCcw size={18} />{t("analyseAgain")}</button>}
        {!status && <button className="btn btn--primary btn--block" onClick={() => void exportReport(patient)} disabled={exporting}>{exporting ? <Loader2 size={18} className="spin" /> : <Download size={18} />}{exporting ? t("exporting") : t("exportReport")}</button>}
        {patient.source === "live" && (!clinic || patient.mine || isAdmin(session)) && <button className="btn btn--ghost-danger btn--block" onClick={() => void remove()}><Trash2 size={17} />{t("deleteOne")}</button>}
        {onServer && isAdmin(session) && <button className="btn btn--ghost-danger btn--block" onClick={() => void removePatient()}><UserX size={17} />{t("patientDelete")}</button>}
      </div>
    </Sheet>
  );
}
