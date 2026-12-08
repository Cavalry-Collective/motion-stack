import { useSyncExternalStore } from "react";

import { runViewTransition } from "@/lib/view-transition";

/**
 * The colour-scheme preference. CSS only knows the resolved scheme — globals.css
 * styles `[data-theme="dark"]` — so "auto" is resolved here against the OS setting
 * and re-resolved live while it stays the preference.
 */
export type ThemePreference = "auto" | "light" | "dark";

const STORAGE_KEY = "lora-studio.theme";
const DEFAULT_PREFERENCE: ThemePreference = "auto";
const darkQuery = "(prefers-color-scheme: dark)";

function readStoredPreference(): ThemePreference {
  const stored = localStorage.getItem(STORAGE_KEY);
  return stored === "light" || stored === "dark" || stored === "auto"
    ? stored
    : DEFAULT_PREFERENCE;
}

let activePreference: ThemePreference = readStoredPreference();
const listeners = new Set<() => void>();

function resolvedScheme(preference: ThemePreference): "light" | "dark" {
  if (preference !== "auto") return preference;
  return window.matchMedia(darkQuery).matches ? "dark" : "light";
}

function applyScheme(): void {
  document.documentElement.dataset.theme = resolvedScheme(activePreference);
}

/**
 * Applies a preference change. When the colours actually change, the new scheme fades in
 * over the old one (styles/globals.css) instead of repainting the page in one frame.
 */
function changeScheme(notify: () => void): void {
  if (document.documentElement.dataset.theme === resolvedScheme(activePreference)) {
    notify();
    return;
  }
  runViewTransition(() => {
    applyScheme();
    notify();
  }, "theme");
}

export function getThemePreference(): ThemePreference {
  return activePreference;
}

export function setThemePreference(next: ThemePreference): void {
  if (next === activePreference) return;
  activePreference = next;
  localStorage.setItem(STORAGE_KEY, next);
  changeScheme(() => {
    for (const listener of listeners) listener();
  });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useThemePreference(): ThemePreference {
  return useSyncExternalStore(subscribe, getThemePreference);
}

/**
 * Applies the stored preference and keeps "auto" tracking the OS setting.
 * Called once at boot (src/main.tsx), before the first render paints.
 */
export function initTheme(): void {
  applyScheme();
  window.matchMedia(darkQuery).addEventListener("change", () => {
    if (activePreference === "auto") changeScheme(() => {});
  });
}
