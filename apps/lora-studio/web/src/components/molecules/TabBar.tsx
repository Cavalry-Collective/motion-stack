import { useEffect, useId, useRef } from "react";
import type { ReactNode } from "react";

import { cn } from "@/lib/cn";
import { FADE_RIGHT_EDGE_CLASS, revealSideways, useMoreToTheRight } from "@/lib/use-sideways-scroll";

export type TabOption<T extends string> = {
  value: T;
  label: string;
};

/**
 * Horizontal tab list over a shared panel. Pure presentation — the parent owns the
 * selected value and the panel content. Pass `panelId` (and put it on the panel
 * element with `role="tabpanel"`) so each tab announces what it controls; without
 * it the bar degrades to a plain segmented switch.
 *
 * Keyboard: the arrow keys, Home and End select a tab and move focus with it, so the
 * next key press starts from the tab the user can see is selected.
 *
 * The tabs stay on one line and scroll sideways when they do not fit (a phone),
 * with a fade on the edge that hides more; the selected tab is scrolled into view.
 * Wrapping them would float the active underline mid-block.
 *
 * `trailing` sits at the end of the row, right-aligned on the same baseline rule —
 * a filter or view switch that belongs to the panel (use the sm control size so it
 * stays shorter than the tabs). On a narrow screen it wraps *above* the tabs, so the
 * active underline always stays on the bar's bottom rule.
 *
 * The active tab is underlined in the foreground colour: red is kept for the one
 * primary action and for links (FR-030).
 */
export function TabBar<T extends string>({
  options,
  value,
  onChange,
  label,
  panelId,
  trailing,
  className,
}: {
  options: readonly TabOption<T>[];
  value: T;
  onChange: (value: T) => void;
  label: string;
  panelId?: string;
  trailing?: ReactNode;
  className?: string;
}) {
  const idBase = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef(new Map<T, HTMLButtonElement>());
  const moreToTheRight = useMoreToTheRight(listRef);

  useEffect(() => {
    const list = listRef.current;
    const tab = tabRefs.current.get(value);
    if (list && tab) revealSideways(list, tab);
  }, [value]);

  return (
    // wrap-reverse puts a wrapped `trailing` on the line above the tabs; in that mode
    // `items-start` aligns each line to the bottom rule.
    <div
      className={cn(
        "flex min-w-[0px] flex-wrap-reverse items-start justify-between gap-x-3 border-b border-border",
        className,
      )}
    >
      {/* The list, not each tab, overlaps the bar's rule by a pixel: a scroller clips
          what overflows it, so a tab's own negative margin would be cut off. */}
      <div
        ref={listRef}
        role="tablist"
        aria-label={label}
        className={cn(
          "relative -mb-px flex min-w-[0px] flex-nowrap gap-1 overflow-x-auto overflow-y-hidden",
          "[scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
          moreToTheRight && FADE_RIGHT_EDGE_CLASS,
        )}
      >
        {options.map((option, index) => {
          const selected = option.value === value;
          return (
            <button
              key={option.value}
              ref={(element) => {
                if (element) tabRefs.current.set(option.value, element);
                else tabRefs.current.delete(option.value);
              }}
              id={`${idBase}-${option.value}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={panelId}
              tabIndex={selected ? 0 : -1}
              className={cn(
                "relative flex-none cursor-pointer border-0 border-b-2 bg-transparent px-3 py-2 text-200 font-medium whitespace-nowrap transition-colors duration-fast ease-standard active:bg-muted",
                selected
                  ? "border-foreground text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
              onClick={() => onChange(option.value)}
              onKeyDown={(event) => {
                if (event.key !== "ArrowRight" && event.key !== "ArrowLeft" && event.key !== "Home" && event.key !== "End") return;
                event.preventDefault();
                const nextIndex =
                  event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? options.length - 1
                      : (index + (event.key === "ArrowRight" ? 1 : -1) + options.length) % options.length;
                const next = options[nextIndex].value;
                onChange(next);
                tabRefs.current.get(next)?.focus();
              }}
            >
              {option.label}
            </button>
          );
        })}
      </div>
      {trailing ? <div className="ml-auto flex items-center gap-2 py-1">{trailing}</div> : null}
    </div>
  );
}
