import { interpret, type InferenceResult } from "@/lib/clinical";
import { useI18n } from "@/lib/i18n";

export function MetricsCard({ result, live }: { result: InferenceResult | null | undefined; live: boolean }) {
  const { t } = useI18n();
  const analysis = interpret(result, t);
  return (
    <section className="panel metrics">
      <div className="panel__head"><h3>{t("modelResults")}</h3><span className={`tag ${live ? "tag--live" : "tag--demo"}`}>{live ? t("modelTag") : t("demo")}</span></div>
      <ul className="metrics__list">
        {analysis.metrics.map((metric) => (
          <li key={metric.key} className={metric.status === "positive" ? "is-positive" : metric.status === "uncertain" ? "is-uncertain" : ""}>
            <div className="metrics__top"><span className={`cond-dot cond-dot--${metric.key}`} /><span className="metrics__name">{metric.label}</span><span className={`metrics__flag ${metric.status === "positive" ? "metrics__flag--pos" : metric.status === "uncertain" ? "metrics__flag--unc" : ""}`}>{metric.status === "positive" ? t("positiveShort") : metric.status === "uncertain" ? t("uncertainShort") : t("negativeShort")}</span><strong className="metrics__value">{metric.value}%</strong></div>
            <div className="meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={metric.value} aria-label={metric.label}><span className={`fill fill--${metric.key}`} style={{ width: `${metric.value}%` }} /></div>
            {metric.key === "dr" && result?.dr_grade && <div className="grades">{analysis.drProbabilities.slice(0, 5).map((p, i) => <span key={i} className={i === result.dr_grade?.class ? "is-max" : ""}><small>{t("grade")} {i}</small>{Math.round(p * 100)}%</span>)}</div>}
          </li>
        ))}
      </ul>
      {live && <details className="raw"><summary>{t("rawResponse")}</summary><pre>{JSON.stringify(result, null, 2)}</pre></details>}
    </section>
  );
}
