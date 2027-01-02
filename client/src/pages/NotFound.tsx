import { House } from "lucide-react";
import { FundusArt } from "@/components/FundusArt";
import { translate, type Language } from "@/lib/i18n";
import { readSetting } from "@/lib/storage";

export default function NotFound() {
  const language = (readSetting("veya_language") as Language | null) ?? "en";
  return (
    <main className="empty empty--page">
      <FundusArt className="empty__art" />
      <strong>{translate(language, "pageNotFound")}</strong>
      <a className="btn btn--primary" href="/"><House size={18} />{translate(language, "main")}</a>
    </main>
  );
}
