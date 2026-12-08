import { Search, X } from "lucide-react";
import { useEffect, useState } from "react";

import { Input } from "@/components/atoms/Input";
import { t } from "@/i18n";
import { cn } from "@/lib/cn";

/**
 * The one global search box a table's toolbar leads with (design-guide.html → Tables &
 * grids → Anatomy). It matches as you type and behaves as a filter, so it clears like
 * one: the ✕ is part of the control rather than a separate toolbar action.
 *
 * Typing is local state and only debounced values reach `onChange`, so the caller can
 * put the term straight in the URL without a request per keystroke
 * (apps/lora-studio/web/CLAUDE.md → "Avoid indicator flicker": ~250 ms for live filtering).
 */
const DEBOUNCE_MS = 250;

export function SearchInput({
  value,
  onChange,
  label,
  placeholder,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder?: string;
  className?: string;
}) {
  const [draft, setDraft] = useState(value);
  const [lastValue, setLastValue] = useState(value);

  // The URL is the source of truth: a back/forward step or a cleared filter has to win
  // over whatever was typed, otherwise the box and the results disagree. Adjusted
  // during render rather than in an effect — React re-renders before painting, so the
  // box never flashes the stale term (react.dev "You Might Not Need an Effect").
  if (value !== lastValue) {
    setLastValue(value);
    setDraft(value);
  }

  useEffect(() => {
    if (draft === value) return;
    const timer = setTimeout(() => onChange(draft), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [draft, value, onChange]);

  return (
    // Padding clears the two inline affordances. Both sides are scale steps, not eyeballed:
    // this project remaps the spacing scale (`--spacing-6` is 4rem, and there is no
    // step 7), so Tailwind's default numeric intuition is wrong here.
    <div className={cn("relative min-w-0 flex-1 sm:max-w-(--search-width)", className)}>
      {/* An icon, not a text glyph. U+2315 rendered at whatever size and weight the
          user's font happened to give it, where every other icon in the app is lucide at
          an icon-size token.

          `top`/`bottom` are inline because this app resets `--spacing` to `initial`, and
          Tailwind builds every inset utility — `inset-y-0` included — on that multiplier,
          so the rule is never emitted at all. Without it the span had no vertical anchor,
          fell to its static position at the top of the wrapper, and drew the icon over
          the field's top border.
          `left-2` is safe: named scale steps like `--spacing-2` do survive the reset. */}
      <span
        className="pointer-events-none absolute left-2 flex items-center text-muted-foreground"
        style={{ top: 0, bottom: 0 }}
      >
        <Search className="size-(--icon-size-sm)" aria-hidden />
      </span>
      <Input
        type="search"
        size="sm"
        aria-label={label}
        placeholder={placeholder}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        className="pr-5 pl-5 [&::-webkit-search-cancel-button]:hidden"
      />
      {draft ? (
        <button
          type="button"
          onClick={() => {
            setDraft("");
            onChange("");
          }}
          aria-label={t("table.search_clear")}
          style={{ top: 0, bottom: 0 }}
          className={cn(
            "absolute right-2 flex cursor-pointer items-center",
            "text-muted-foreground hover:text-foreground",
          )}
        >
          {/* Same treatment as the magnifier — one glyph and one icon inside a single
              control would read as two different sizes and weights. */}
          <X className="size-(--icon-size-sm)" aria-hidden />
        </button>
      ) : null}
    </div>
  );
}
