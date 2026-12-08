import { getLocale } from "@/i18n";
import type { Locale } from "@/i18n";

/**
 * The one shared date-formatting helper (apps/lora-studio/web/CLAUDE.md "Coding standards" —
 * "one shared formatting helper for dates ... never inline per-component formatting").
 * It follows the chosen app language; the timezone is left to the runtime's own (this
 * is a single-operator local tool, so "local time" is the correct time, not a fixed one).
 *
 * Always an absolute date and time, never "3 hours ago". The relative forms the
 * workflows mockup showed read well but answered the wrong question: reconciling a run
 * against GPU spend needs the timestamp itself, and "yesterday" is not one (review
 * rounds 1 and 4).
 */

const INTL_LOCALE: Record<Locale, string> = { en: "en-US", cn: "zh-CN" };

// Built on first use per language, not at module load, so a language switch
// formats with the new language.
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(locale: Locale, seconds: boolean): Intl.DateTimeFormat {
  const key = `${locale}:${seconds}`;
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(INTL_LOCALE[locale], { dateStyle: "medium", timeStyle: seconds ? "medium" : "short" });
    formatters.set(key, formatter);
  }
  return formatter;
}

/**
 * `seconds` tells apart two entries made within the same minute. Pass it only where such
 * entries sit side by side, since the seconds are noise everywhere else.
 */
export function formatDateTime(iso: string, { seconds = false }: { seconds?: boolean } = {}): string {
  return formatterFor(getLocale(), seconds).format(new Date(iso));
}
