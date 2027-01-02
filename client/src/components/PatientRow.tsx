import { Check, ChevronRight, CircleCheck, CloudOff, EyeOff, ImageOff, Loader2, Stethoscope, TriangleAlert } from "lucide-react";
import { FundusArt } from "@/components/FundusArt";
import { scoreText } from "@/lib/clinical";
import { useI18n } from "@/lib/i18n";
import { scanWhen, type Patient } from "@/lib/scans";

export function FundusThumb({ variant, image }: { variant: string; image?: string }) {
  return <span className={`thumb thumb--${variant}`} aria-hidden="true">{image ? <img src={image} alt="" /> : <FundusArt detail={false} />}</span>;
}

function RiskBadge({ risk }: { risk: Patient["risk"] }) {
  const { t } = useI18n();
  return <span className={`badge badge--${risk === "High risk" ? "risk" : "ok"}`}>{risk === "High risk" ? <TriangleAlert size={13} /> : <CircleCheck size={13} />}{risk === "High risk" ? t("highRiskFilter") : t("normalFilter")}</span>;
}

const STATUS_ICON = { waiting: CloudOff, refused: TriangleAlert, queued: Loader2, unreadable: ImageOff, failed: TriangleAlert, hidden: EyeOff };
type Unfinished = keyof typeof STATUS_ICON;
/** Something else than an answer of the AI: not sent, in the queue, unreadable, failed, or kept back until the doctor has answered. */
export const unfinished = ({ status, hidden }: Patient): Unfinished | null => (status && status !== "done" ? status : hidden ? "hidden" : null);

function StatusBadge({ status }: { status: Unfinished }) {
  const { t } = useI18n();
  const Icon = STATUS_ICON[status];
  return <span className={`badge badge--${status === "queued" || status === "waiting" || status === "hidden" ? "wait" : "warn"}`}><Icon size={13} className={status === "queued" ? "spin" : ""} />{t(`st_${status}`)}</span>;
}

export function PatientRow({ patient, onClick, selectable, selected }: { patient: Patient; onClick?: () => void; selectable?: boolean; selected?: boolean }) {
  const { language, t } = useI18n();
  const status = unfinished(patient);
  return (
    <button className={`patient-row${selected ? " is-selected" : ""}`} onClick={onClick} aria-pressed={selectable ? selected : undefined}>
      {selectable && <span className={`check${selected ? " is-on" : ""}${patient.source !== "live" ? " is-locked" : ""}`} aria-hidden="true">{selected && <Check size={13} strokeWidth={3} />}</span>}
      <FundusThumb variant={patient.thumb} image={patient.image} />
      <span className="patient-row__main">
        <span className="patient-row__name">{patient.name}{patient.source === "demo" && <span className="tag tag--demo">{t("demo")}</span>}{patient.reviewed && <Stethoscope size={15} className="patient-row__seen" aria-label={t("reviewed")} />}</span>
        <span className="patient-row__meta">{patient.id && <span>{patient.id}</span>}<span>{scanWhen(patient, language, t)}</span></span>
      </span>
      <span className="patient-row__eye">{patient.eye}</span>
      <span className="patient-row__end">{status ? <StatusBadge status={status} /> : <><RiskBadge risk={patient.risk} /><span className="patient-row__score">{scoreText(patient)}</span></>}</span>
      <ChevronRight size={18} className="patient-row__chev" aria-hidden="true" />
    </button>
  );
}
