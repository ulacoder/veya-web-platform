import { useState } from "react";
import { toast } from "sonner";
import { readInferenceEndpoint } from "@/lib/endpoint";
import { useI18n } from "@/lib/i18n";
import { activeProfile } from "@/lib/profiles";
import { downloadReport } from "@/lib/report";
import type { Patient } from "@/lib/scans";

export function useReportExport() {
  const { language, t } = useI18n();
  const [exporting, setExporting] = useState(false);
  const exportReport = async (scan: Patient) => {
    if (exporting) return;
    setExporting(true);
    try {
      const profile = activeProfile();
      let host = "";
      if (scan.source === "live") { try { host = new URL(readInferenceEndpoint()).host; } catch { host = ""; } }
      const name = await downloadReport(scan, language, t, { name: profile?.name, hospital: profile?.hospital, email: profile?.email }, host);
      toast.success(t("pdfReady").replace("{name}", name));
    } catch (error) {
      console.error(error);
      toast.error(t("pdfFailed"));
    } finally {
      setExporting(false);
    }
  };
  return { exporting, exportReport };
}
