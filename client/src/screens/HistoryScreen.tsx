import { useState } from "react";
import { AlertCircle, Check, FileDown, ListChecks, Search, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { PatientRow } from "@/components/PatientRow";
import { useHistory, type HistoryQuery } from "@/hooks/useHistory";
import { removeScan } from "@/lib/clinicScans";
import { useI18n } from "@/lib/i18n";
import { exportScansCsv, scanKey, type Patient } from "@/lib/scans";
import { isAdmin, useSession } from "@/lib/session";

type RiskFilter = HistoryQuery["risk"];

export function HistoryScreen({ showDemo, onSelect }: { showDemo: boolean; onSelect: (patient: Patient) => void }) {
  const { language, t } = useI18n();
  const { session } = useSession();
  const [filter, setFilter] = useState<RiskFilter>("all");
  const [query, setQuery] = useState("");
  const [manageMode, setManageMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const { items: filtered, counts, failed, more, all } = useHistory({ q: query, risk: filter }, showDemo);
  const filterLabel = (item: RiskFilter) => item === "all" ? t("allFilter") : item === "high" ? t("highRiskFilter") : t("normalFilter");
  const clinic = session.mode === "clinic";
  const mayDelete = (patient: Patient) => patient.source === "live" && (!clinic || patient.mine || isAdmin(session));
  const selectedScans = filtered.filter((patient) => mayDelete(patient) && selectedIds.includes(scanKey(patient)));
  const toggleSelected = (patient: Patient) => { if (!mayDelete(patient)) { if (!clinic) toast.info(t("demoLocked")); return; } const key = scanKey(patient); setSelectedIds((ids) => ids.includes(key) ? ids.filter((id) => id !== key) : [...ids, key]); };
  const removeSelected = async () => {
    if (!selectedScans.length || !window.confirm(t("deleteConfirm").replace("{count}", String(selectedScans.length)))) return;
    const results = await Promise.all(selectedScans.map((scan) => removeScan(scan, session)));
    const failed = results.filter((done) => !done).length;
    setSelectedIds([]);
    if (failed) toast.error(t("deleteFailed")); else toast.success(t("deleted"));
  };
  const exportCsv = async () => {
    try { exportScansCsv(await all(), language, t); toast.success(t("csvExported")); } catch { toast.error(t("serverSilent")); }
  };
  return (
    <div className="page">
      <header className="page-head page-head--row">
        <div><h1>{t("history")}</h1><p className="page-head__sub">{t(clinic ? "clinicHistory" : "historyStored")}</p></div>
        <div className="page-actions">
          <button className="btn btn--secondary btn--sm" onClick={() => void exportCsv()} disabled={!filtered.length}><FileDown size={17} />{t("exportCsv")}</button>
          <button className={`btn btn--sm ${manageMode ? "btn--primary" : "btn--secondary"}`} onClick={() => { setManageMode(!manageMode); setSelectedIds([]); }} aria-pressed={manageMode}>{manageMode ? <Check size={17} /> : <ListChecks size={17} />}{manageMode ? t("doneShort") : t("manageShort")}</button>
        </div>
      </header>
      <section className="kpis kpis--compact" aria-label={t("total")}>
        <div className="kpi"><span className="kpi__label">{t("total")}</span><strong className="kpi__value">{counts?.all ?? "—"}</strong></div>
        <div className="kpi"><span className="kpi__label">{t("normal")}</span><strong className="kpi__value">{counts ? Math.round((counts.normal / (counts.all || 1)) * 100) : "—"}<small>%</small></strong></div>
        <div className="kpi kpi--risk"><span className="kpi__label">{t("followups")}</span><strong className="kpi__value">{counts?.high ?? "—"}</strong></div>
      </section>
      <div className="toolbar">
        <label className="search"><Search size={18} aria-hidden="true" /><input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("search")} aria-label={t("search")} />{query && <button onClick={() => setQuery("")} aria-label={t("close")}><X size={16} /></button>}</label>
        <div className="seg" role="radiogroup" aria-label={t("allFilter")}>{(["all", "high", "normal"] as RiskFilter[]).map((item) => <button key={item} role="radio" aria-checked={filter === item} className={filter === item ? "is-active" : ""} onClick={() => setFilter(item)}>{filterLabel(item)}<span className="seg__count">{counts?.[item] ?? "—"}</span></button>)}</div>
      </div>
      {manageMode && <div className="manage-bar"><span>{t("selectedCount").replace("{n}", String(selectedScans.length))}</span>{!clinic && <span className="manage-bar__hint">{t("demoLocked")}</span>}<button className="btn btn--danger btn--sm" disabled={!selectedScans.length} onClick={() => void removeSelected()}><Trash2 size={16} />{t("delete")}</button></div>}
      {failed && <p className="note note--warn history-note" role="status"><AlertCircle size={18} />{t("serverSilent")}</p>}
      <section className="panel panel--flush">
        {filtered.length ? <div className="list">{filtered.map((patient) => <PatientRow key={`${patient.source}-${scanKey(patient)}`} patient={patient} selectable={manageMode} selected={selectedIds.includes(scanKey(patient))} onClick={() => manageMode ? toggleSelected(patient) : onSelect(patient)} />)}</div> : <div className="empty"><Search size={22} /><strong>{counts?.all ? t("noFound") : t("resultsEmpty")}</strong><span>{counts?.all ? t("tryAgain") : t("resultsEmptyHint")}</span></div>}
      </section>
      {more && <button className="btn btn--secondary btn--block" onClick={more}>{t("showMore")}</button>}
    </div>
  );
}
