import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { api } from "@/lib/api";
import { LanguageContext, translate, type Language } from "@/lib/i18n";
import { readWaiting } from "@/lib/outbox";
import { ACTIVE_PROFILE_KEY } from "@/lib/profiles";
import { demoSession, readSession, rememberSession, SessionContext, type Session } from "@/lib/session";
import { readSetting, writeSetting } from "@/lib/storage";
import { AuthScreen, type AuthLink } from "@/screens/AuthScreen";
import { Shell } from "@/screens/Shell";

function savedLanguage(): Language {
  const saved = readSetting("veya_language");
  return saved === "ru" || saved === "kk" || saved === "en" ? saved : "en";
}

function readLink(): AuthLink | null {
  const kind = window.location.pathname.slice(1);
  const token = window.location.hash.slice(1);
  if (kind !== "invite" && kind !== "reset") return null;
  window.history.replaceState(null, "", "/"); // the token must not stay in the address bar
  return token ? { kind, token } : null;
}

export default function Home() {
  const [language, setLanguage] = useState(savedLanguage);
  const [link, setLink] = useState(readLink);
  const [session, setSession] = useState<Session | null>(() => (link ? null : demoSession()));
  const [ready, setReady] = useState(Boolean(link || session));
  const t = useCallback((key: string) => translate(language, key), [language]);

  useEffect(() => { document.documentElement.lang = language; }, [language]);
  useEffect(() => {
    if (ready) return;
    void readSession().catch(() => null).then((found) => { setSession(found); setReady(true); });
  }, []);
  useEffect(() => { if (ready) rememberSession(session); }, [ready, session]);

  // The sign-in ran out or the access was switched off. What is not sent yet stays on this device.
  useEffect(() => {
    const out = () => setSession((now) => (now?.mode === "clinic" ? null : now));
    window.addEventListener("veya-signed-out", out);
    return () => window.removeEventListener("veya-signed-out", out);
  }, []);

  const enter = (next: Session) => {
    if (next.mode === "clinic") writeSetting(ACTIVE_PROFILE_KEY, null); // the next visit opens the clinic, not the demo
    setLink(null);
    setSession(next);
  };
  const leave = async () => {
    if (session?.mode === "clinic") {
      const unsent = (await readWaiting(session)).length;
      if (unsent && !window.confirm(t("unsentOnLogout").replace("{n}", String(unsent)))) return;
      await api("DELETE", "/session").catch(() => undefined);
    } else writeSetting(ACTIVE_PROFILE_KEY, null);
    setSession(null);
  };

  const words = useMemo(() => ({ language, setLanguage: (next: Language) => { setLanguage(next); writeSetting("veya_language", next); }, t }), [language, t]);
  if (!ready) return <main className="empty empty--page" aria-busy="true"><Loader2 size={28} className="spin" /></main>;
  return (
    <LanguageContext.Provider value={words}>
      {session
        ? <SessionContext.Provider value={{ session, change: setSession, leave: () => void leave() }}><Shell key={`${session.id} ${session.mode === "clinic" ? session.clinicId : ""}`} /></SessionContext.Provider>
        : <AuthScreen link={link} onSession={enter} />}
    </LanguageContext.Provider>
  );
}
