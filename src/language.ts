import { managed, readPreference, savePreference } from "./preferences";
import { locale, localeSettings } from "nsh";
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
  const ready = readPreference("language")
    .then((saved) => {
      if (!selected && (saved === "zh-CN" || saved === "en")) {
        setLocale(saved);
      }
    })
    .catch(() => {});
  const choose = (language: Language) => {
    if (managed("language")) {
      return;
    }

    selected = true;
    setLocale(language);
    savePreference("language", language);
  };

  return Object.assign(choose, { ready });
}

export type ErrorKey = Extract<TranslationKey, `error.${string}`>;

export interface Notice {
  key: ErrorKey;
  status?: number;
  room?: string;
}

export function noticeText(notice: Notice | null) {
  if (!notice) {
    return "";
  }

  const text =
    notice.key === "error.http"
      ? t("error.http", { status: notice.status ?? 0 })
      : t(notice.key);
  return notice.room ? notice.room + " · " + text : text;
}

const dateFormatters = new Map<string, Intl.DateTimeFormat>();
const timeFormatters = new Map<string, Intl.DateTimeFormat>();

function getDateFormatter(loc: string, long: boolean) {
  const key = (long ? "L:" : "S:") + loc;
  let fmt = dateFormatters.get(key);

  if (!fmt) {
    fmt = new Intl.DateTimeFormat(loc, {
      year: "numeric",
      month: long ? "long" : "numeric",
      day: "numeric",
    });

    if (dateFormatters.size >= 16) {
      dateFormatters.clear();
    }

    dateFormatters.set(key, fmt);
  }

  return fmt;
}

function getTimeFormatter(loc: string, seconds: boolean, hourCycle?: Intl.LocaleHourCycleKey) {
  const key = `${seconds ? "S" : "M"}:${hourCycle ?? ""}:${loc}`;
  let fmt = timeFormatters.get(key);

  if (!fmt) {
    fmt = new Intl.DateTimeFormat(loc, {
      hour: "2-digit",
      minute: "2-digit",
      second: seconds ? "2-digit" : undefined,
      hourCycle,
    });

    if (timeFormatters.size >= 16) {
      timeFormatters.clear();
    }

    timeFormatters.set(key, fmt);
  }

  return fmt;
}

function formatLocale() {
  const active = locale();
  const prefix = active.split("-")[0].toLowerCase() + "-";
  const system = localeSettings().languages.find((lang) =>
    lang.toLowerCase().startsWith(prefix),
  );

  return system || active;
}

export function formatLocalDate(time: number | string | Date, long = false) {
  const date = time instanceof Date ? time : new Date(time);

  if (!Number.isFinite(date.getTime())) {
    return "";
  }

  try {
    return getDateFormatter(formatLocale(), long).format(date);
  } catch {
    return date.toLocaleDateString(formatLocale(), {
      year: "numeric",
      month: long ? "long" : "numeric",
      day: "numeric",
    });
  }
}

export function formatLocalTime(time: number | string | Date, seconds = false) {
  const date = time instanceof Date ? time : new Date(time);

  if (!Number.isFinite(date.getTime())) {
    return "";
  }

  try {
    return getTimeFormatter(formatLocale(), seconds, localeSettings().hourCycle).format(date);
  } catch {
    return date.toLocaleTimeString(formatLocale(), {
      hour: "2-digit",
      minute: "2-digit",
      second: seconds ? "2-digit" : undefined,
      hourCycle: localeSettings().hourCycle,
    });
  }
}

export function localStamp(time: number | string | Date) {
  return [formatLocalDate(time), formatLocalTime(time, true)].filter(Boolean).join(" ");
}

export function localNumber(value: number, decimals = 0) {
  if (!Number.isFinite(value)) {
    return "—";
  }

  return value.toLocaleString(formatLocale(), {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}
