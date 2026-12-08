/**
 * Paints the stored colour scheme before the first frame.
 *
 * This runs as a render-blocking classic script from <head>, which is the whole point:
 * src/main.tsx is a module, so it is deferred until after the document has parsed and
 * painted. By then the page has already shown the light background, and a dark-scheme
 * user sees a white flash on every single load.
 *
 * It is a separate file rather than an inline <script> because vercel.json sends
 * `script-src 'self'` — an inline block would need a CSP hash kept in step with its own
 * contents, and this file needs no such bookkeeping.
 *
 * STORAGE_KEY and the accepted values are duplicated from src/lib/theme.ts, which owns
 * them. There is no import to share: this must run before any bundle does. If the key
 * changes there, change it here.
 */
(function () {
  var STORAGE_KEY = "lora-studio.theme";
  var scheme;
  try {
    var stored = localStorage.getItem(STORAGE_KEY);
    scheme = stored === "light" || stored === "dark" ? stored : null;
  } catch {
    // Private mode or blocked storage: fall through to the OS setting.
    scheme = null;
  }
  if (!scheme) {
    scheme = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  document.documentElement.dataset.theme = scheme;
})();
