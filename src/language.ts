import { locale, localeSettings, Storage } from "nsh";
import { setLocale, t, type TranslationKey } from "nsh/i18n";

export const languages = ["zh-CN", "en"] as const;
export type Language = (typeof languages)[number];

export function initialLanguage(tag: string): Language {
  return /^zh(?:[-_]|$)/i.test(tag) ? "zh-CN" : "en";
}

export function useLanguage() {
  // Pin the primary system locale to one of our two languages. A secondary
  // Chinese preference must not override a non-Chinese primary locale.
  setLocale(initialLanguage(localeSettings().languages[0] || locale()));
  let selected = false;
  void Storage.getItem("language")
    .then((saved) => {
      if (!selected && (saved === "zh-CN" || saved === "en")) setLocale(saved);
    })
    .catch(() => {});
  return (language: Language) => {
    selected = true;
    setLocale(language);
    void Storage.setItem("language", language).catch(() => {});
  };
}

export type ErrorKey = Extract<TranslationKey, `error.${string}`>;
export interface Notice {
  key: ErrorKey;
  status?: number;
  room?: string;
}

export function noticeText(notice: Notice | null) {
  if (!notice) return "";
  const text = notice.key === "error.http" ? t("error.http", { status: notice.status ?? 0 }) : t(notice.key);
  return notice.room ? notice.room + " · " + text : text;
}
