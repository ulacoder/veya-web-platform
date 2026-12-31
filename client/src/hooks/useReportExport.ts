import { useState } from "react";
import { toast } from "sonner";
import { withPictures } from "@/lib/clinicScans";
import { readInferenceEndpoint } from "@/lib/endpoint";
import { useI18n } from "@/lib/i18n";
import { downloadReport } from "@/lib/report";
import type { Patient } from "@/lib/scans";
import { useSession } from "@/lib/session";

export function useReportExport() {
  const { language, t } = useI18n();
  const { session } = useSession();
  const [exporting, setExporting] = useState(false);
  const exportReport = async (scan: Patient) => {
    if (exporting) return;
    setExporting(true);
    try {
      let host = "";
      if (scan.source === "live") { try { host = session.mode === "clinic" ? window.location.host : new URL(readInferenceEndpoint()).host; } catch { host = ""; } }
      const name = await downloadReport(await withPictures(scan), language, t, { name: session.name, hospital: session.hospital, email: session.email }, host);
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
