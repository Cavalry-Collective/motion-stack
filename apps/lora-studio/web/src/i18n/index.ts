import { useSyncExternalStore } from "react";

import { cn } from "./cn";
import { en } from "./en";

export type MessageKey = keyof typeof en;
export type Locale = "en" | "cn";

/** `en` is the reference every other locale mirrors (parity is CI-enforced). */
const dictionaries: Record<Locale, Record<MessageKey, string>> = { en, cn };

const STORAGE_KEY = "lora-studio.locale";
const DEFAULT_LOCALE: Locale = "en";

function readStoredLocale(): Locale {
  const stored = localStorage.getItem(STORAGE_KEY);
  return stored === "en" || stored === "cn" ? stored : DEFAULT_LOCALE;
}

let activeLocale: Locale = readStoredLocale();
const listeners = new Set<() => void>();

export function getLocale(): Locale {
  return activeLocale;
}

export function setLocale(next: Locale): void {
  if (next === activeLocale) return;
  activeLocale = next;
  localStorage.setItem(STORAGE_KEY, next);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The active locale as reactive state. The app root keys itself on this value
 * (src/main.tsx), so a switch re-renders every `t()` call site without a reload.
 */
export function useLocale(): Locale {
  return useSyncExternalStore(subscribe, getLocale);
}

/**
 * Resolves a copy key, filling `{name}` placeholders. Typed against the reference
 * dictionary, so a key that doesn't exist is a compile error rather than a
 * "chrome.sign_out" string rendered to a user.
 */
export function t(key: MessageKey, values?: Record<string, string | number>): string {
  const message = dictionaries[activeLocale][key];
  if (!values) return message;

  return message.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in values ? String(values[name]) : match,
  );
}

/** A key stem with both a `_one` and an `_other` form, e.g. "upload.image_count". */
export type PluralKey = {
  [K in MessageKey]: K extends `${infer Stem}_one` ? (`${Stem}_other` extends MessageKey ? Stem : never) : never;
}[MessageKey];

const PLURAL_LOCALE: Record<Locale, string> = { en: "en-US", cn: "zh-CN" };

/**
 * A count in a sentence: picks the `_one` or `_other` form by the language's own
 * plural rule and fills `{count}`, so "1 images" cannot happen. Chinese has one form,
 * so its `_one` and `_other` hold the same text.
 */
export function tCount(key: PluralKey, count: number, values?: Record<string, string | number>): string {
  const form = new Intl.PluralRules(PLURAL_LOCALE[activeLocale]).select(count) === "one" ? "one" : "other";
  return t(`${key}_${form}` as MessageKey, { count, ...values });
}

/** Names joined as the language joins a list: "Training and Connections", "训练和连接". */
export function formatList(items: readonly string[]): string {
  return new Intl.ListFormat(PLURAL_LOCALE[activeLocale], { type: "conjunction" }).format(items);
}

/** A US dollar amount as the language writes it: "$12.35", "US$12.35". */
export function formatUsd(amount: number): string {
  return new Intl.NumberFormat(PLURAL_LOCALE[activeLocale], { style: "currency", currency: "USD" }).format(amount);
}
