import { zhCN, type MessageKey } from "./zh-CN";

export type Locale = "zh-CN";

const locales: Record<Locale, Record<MessageKey, string>> = {
  "zh-CN": zhCN,
};

let current: Locale = "zh-CN";

/** Translate a message key, replacing {placeholders} with variables. */
export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  let text: string = locales[current][key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      text = text.replaceAll(`{${k}}`, String(v));
    }
  }
  return text;
}

export function setLocale(locale: Locale) {
  current = locale;
}

export type { MessageKey };
