import { createContext, useContext } from "react";
import { en } from "@/locales/en";
import { kk } from "@/locales/kk";
import { ru } from "@/locales/ru";

export type Language = "en" | "ru" | "kk";
export type T = (key: string) => string;

const texts: Record<Language, Record<string, string>> = { en, ru, kk };
export const translate = (language: Language, key: string) => texts[language][key] || texts.en[key] || key;

export const LanguageContext = createContext<{ language: Language; setLanguage: (language: Language) => void; t: T }>({ language: "en", setLanguage: () => undefined, t: (key) => key });
export const useI18n = () => useContext(LanguageContext);

export function localeFor(language: Language) { return language === "ru" ? "ru-RU" : language === "kk" ? "kk-KZ" : "en-US"; }
