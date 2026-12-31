import { useI18n, type Language } from "@/lib/i18n";

export function LogoMark() {
  return <img className="logo-mark" src="/brand/veya-icon.svg" alt="" width={40} height={40} decoding="async" />;
}

// VEYΛ wordmark: the A is drawn without a crossbar so it mirrors the V of the mark.
export function Wordmark() {
  return (
    <svg className="wordmark" viewBox="0 0 460 100" role="img" aria-label="VEYA" focusable="false">
      <path fill="currentColor" d="M0 0L36 0L57 58L78 0L114 0L74 100L40 100ZM126 0L208 0L208 27L160 27L160 37L200 37L200 63L160 63L160 73L208 73L208 100L126 100ZM220 0L256 0L277 40L298 0L334 0L294 62L294 100L260 100L260 62ZM386 0L420 0L460 100L424 100L403 42L382 100L346 100Z" />
    </svg>
  );
}

export function LanguageSwitcher() {
  const { language, setLanguage, t } = useI18n();
  const options: { value: Language; label: string }[] = [{ value: "kk", label: "KZ" }, { value: "ru", label: "RU" }, { value: "en", label: "EN" }];
  return (
    <div className="lang" role="radiogroup" aria-label={t("language")}>
      {options.map((option) => <button key={option.value} type="button" role="radio" aria-checked={language === option.value} className={language === option.value ? "is-active" : ""} onClick={() => setLanguage(option.value)}>{option.label}</button>)}
    </div>
  );
}
