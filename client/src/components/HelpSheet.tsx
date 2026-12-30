import { ScanEye, ShieldCheck } from "lucide-react";
import { Sheet } from "@/components/Sheet";
import { useI18n } from "@/lib/i18n";

export function HelpSheet({ onClose, onStart }: { onClose: () => void; onStart: () => void }) {
  const { t } = useI18n();
  return (
    <Sheet label={t("helpTitle")} onClose={onClose} className="sheet--help">
      <h2 className="sheet-title">{t("helpTitle")}</h2>
      <ol className="steps">{[1, 2, 3, 4].map((n) => <li key={n}><span className="steps__n">{n}</span><p>{t(`helpStep${n}`)}</p></li>)}</ol>
      <section className="sheet-section"><h3>{t("helpSignalsTitle")}</h3><p className="prose">{t("helpSignals")}</p>
        <ul className="legend"><li><span className="cond-dot cond-dot--dr" />{t("retinopathy")}</li><li><span className="cond-dot cond-dot--glaucoma" />{t("glaucoma")}</li><li><span className="cond-dot cond-dot--cataract" />{t("cataract")}</li></ul>
      </section>
      <div className="note note--warn note--block"><ShieldCheck size={18} /><div><strong>{t("helpDisclaimerTitle")}</strong><p>{t("helpDisclaimer")}</p></div></div>
      <div className="sheet-actions"><button className="btn btn--primary btn--block" onClick={onStart}><ScanEye size={18} />{t("start")}</button></div>
    </Sheet>
  );
}
