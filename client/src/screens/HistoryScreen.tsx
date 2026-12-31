import { useMemo, useState } from "react";
import { Check, FileDown, ListChecks, Search, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { PatientRow } from "@/components/PatientRow";
import { useI18n } from "@/lib/i18n";
import { deleteScan, exportScansCsv, scanKey, type Patient } from "@/lib/scans";

type RiskFilter = "All" | "High risk" | "Normal";

export function HistoryScreen({ history, onSelect }: { history: Patient[]; onSelect: (patient: Patient) => void }) {
  const { language, t } = useI18n();
  const [filter, setFilter] = useState<RiskFilter>("All");
  const [query, setQuery] = useState("");
  const [manageMode, setManageMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const filtered = useMemo(() => history.filter((patient) => (filter === "All" || patient.risk === filter) && `${patient.name} ${patient.id}`.toLowerCase().includes(query.trim().toLowerCase())), [filter, history, query]);
  const filterLabel = (item: RiskFilter) => item === "All" ? t("allFilter") : item === "High risk" ? t("highRiskFilter") : t("normalFilter");
  const normalCount = history.filter((patient) => patient.risk === "Normal").length;
  const highRiskCount = history.filter((patient) => patient.risk === "High risk").length;
  const selectedScans = filtered.filter((patient) => patient.source === "live" && selectedIds.includes(scanKey(patient)));
  const toggleSelected = (patient: Patient) => { if (patient.source !== "live") { toast.info(t("demoLocked")); return; } const key = scanKey(patient); setSelectedIds((ids) => ids.includes(key) ? ids.filter((id) => id !== key) : [...ids, key]); };
  const removeSelected = () => {
    if (!selectedScans.length || !window.confirm(t("deleteConfirm").replace("{count}", String(selectedScans.length)))) return;
    const failed = selectedScans.filter((scan) => !deleteScan(scan)).length;
    setSelectedIds([]);
    if (failed) toast.error(t("deleteFailed")); else toast.success(t("deleted"));
  };
  const exportCsv = () => { exportScansCsv(filtered, language, t); toast.success(t("csvExported")); };
  const counts: Record<RiskFilter, number> = { All: history.length, "High risk": highRiskCount, Normal: normalCount };
  return (
    <div className="page">
      <header className="page-head page-head--row">
        <div><h1>{t("history")}</h1><p className="page-head__sub">{t("historyStored")}</p></div>
        <div className="page-actions">
          <button className="btn btn--secondary btn--sm" onClick={exportCsv} disabled={!filtered.length}><FileDown size={17} />{t("exportCsv")}</button>
          <button className={`btn btn--sm ${manageMode ? "btn--primary" : "btn--secondary"}`} onClick={() => { setManageMode(!manageMode); setSelectedIds([]); }} aria-pressed={manageMode}>{manageMode ? <Check size={17} /> : <ListChecks size={17} />}{manageMode ? t("doneShort") : t("manageShort")}</button>
        </div>
      </header>
      <section className="kpis kpis--compact" aria-label={t("total")}>
        <div className="kpi"><span className="kpi__label">{t("total")}</span><strong className="kpi__value">{history.length}</strong></div>
        <div className="kpi"><span className="kpi__label">{t("normal")}</span><strong className="kpi__value">{history.length ? Math.round((normalCount / history.length) * 100) : 0}<small>%</small></strong></div>
        <div className="kpi kpi--risk"><span className="kpi__label">{t("followups")}</span><strong className="kpi__value">{highRiskCount}</strong></div>
      </section>
      <div className="toolbar">
        <label className="search"><Search size={18} aria-hidden="true" /><input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("search")} aria-label={t("search")} />{query && <button onClick={() => setQuery("")} aria-label={t("close")}><X size={16} /></button>}</label>
        <div className="seg" role="radiogroup" aria-label={t("allFilter")}>{(["All", "High risk", "Normal"] as RiskFilter[]).map((item) => <button key={item} role="radio" aria-checked={filter === item} className={filter === item ? "is-active" : ""} onClick={() => setFilter(item)}>{filterLabel(item)}<span className="seg__count">{counts[item]}</span></button>)}</div>
      </div>
      {manageMode && <div className="manage-bar"><span>{t("selectedCount").replace("{n}", String(selectedScans.length))}</span><span className="manage-bar__hint">{t("demoLocked")}</span><button className="btn btn--danger btn--sm" disabled={!selectedScans.length} onClick={removeSelected}><Trash2 size={16} />{t("delete")}</button></div>}
      <section className="panel panel--flush">
        {filtered.length ? <div className="list">{filtered.map((patient) => <PatientRow key={`${patient.source}-${scanKey(patient)}`} patient={patient} selectable={manageMode} selected={selectedIds.includes(scanKey(patient))} onClick={() => manageMode ? toggleSelected(patient) : onSelect(patient)} />)}</div> : <div className="empty"><Search size={22} /><strong>{history.length ? t("noFound") : t("resultsEmpty")}</strong><span>{history.length ? t("tryAgain") : t("resultsEmptyHint")}</span></div>}
      </section>
    </div>
  );
}
