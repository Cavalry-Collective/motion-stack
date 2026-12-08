/**
 * The last answer for a screen's data, so reopening the screen draws it at once and the
 * fetch only refreshes it. Kept in memory for moves inside the app and in localStorage
 * for a reopened tab. The key carries the build id, so a release that changes a
 * response's shape never renders an answer the new code cannot read. The package
 * version is not enough: it stays put across releases.
 */
const PREFIX = `lora-studio.cache.${__BUILD_ID__}.`;
const ANY_VERSION = "lora-studio.cache.";
const memory = new Map<string, unknown>();

// An earlier build's answers can never be read again, so they only take up room.
try {
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith(ANY_VERSION) && !key.startsWith(PREFIX)) localStorage.removeItem(key);
  }
} catch {
  // Nothing to tidy if the store is blocked.
}

export function readCached<T>(key: string): T | undefined {
  if (memory.has(key)) return memory.get(key) as T;
  try {
    const stored = localStorage.getItem(PREFIX + key);
    if (stored === null) return undefined;
    const value = JSON.parse(stored) as T;
    memory.set(key, value);
    return value;
  } catch {
    return undefined;
  }
}

export function writeCached(key: string, value: unknown): void {
  memory.set(key, value);
  const serialised = JSON.stringify(value);
  try {
    localStorage.setItem(PREFIX + key, serialised);
  } catch {
    // Every LoRA opened adds its answers, so the store can fill. Starting it afresh keeps
    // the newest answer instead of leaving an older copy of this key in place.
    clearStoredAnswers();
    try {
      localStorage.setItem(PREFIX + key, serialised);
    } catch {
      // A blocked store only costs the instant draw in the next tab.
    }
  }
}

function clearStoredAnswers(): void {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(ANY_VERSION)) localStorage.removeItem(key);
    }
  } catch {
    // Nothing to clear if the store is blocked.
  }
}

/**
 * Forget every answer whose key starts with `prefix`, so no screen draws a copy a change
 * has made wrong, such as a list that still holds a deleted LoRA. The next visit loads
 * fresh instead.
 */
export function forgetCached(prefix: string): void {
  for (const key of memory.keys()) {
    if (key.startsWith(prefix)) memory.delete(key);
  }
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(PREFIX + prefix)) localStorage.removeItem(key);
    }
  } catch {
    // Nothing stored to forget if the store is blocked.
  }
}

/** Forget every cached answer, this build's and older ones. Called when the session ends. */
export function clearResourceCache(): void {
  memory.clear();
  clearStoredAnswers();
}
