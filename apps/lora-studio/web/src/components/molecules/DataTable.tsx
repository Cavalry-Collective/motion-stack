import { useEffect, useRef, useState } from "react";
import type { HTMLAttributes, ReactNode, TdHTMLAttributes, ThHTMLAttributes } from "react";

import { Button } from "@/components/atoms/Button";
import { t, tCount } from "@/i18n";
import { cn } from "@/lib/cn";

/**
 * The table primitives (design/app.css `.table-wrap` / `table.data`), bound to the
 * pack's `<DataTable>` rule: the wrapper scrolls horizontally so a wide table never
 * scrolls the page, and cells stay on one line unless a column opts into truncation.
 *
 * `allowMenuOverflow` is the mockup's `.table-wrap--menus`: rows carrying a ⋯ menu
 * can't be clipped by the scroll box, so above `lg` the wrapper stops clipping and
 * below it goes back to scrolling.
 */
export type DataTableProps = HTMLAttributes<HTMLTableElement> & {
  allowMenuOverflow?: boolean;
  toolbar?: React.ReactNode;
  foot?: React.ReactNode;
};

export function DataTable({
  className,
  allowMenuOverflow = false,
  toolbar,
  foot,
  children,
  ...props
}: DataTableProps) {
  return (
    <div
      className={cn(
        "rounded-2 border border-border bg-card",
        allowMenuOverflow ? "overflow-visible" : "overflow-hidden",
      )}
    >
      {toolbar}
      <div className={cn(allowMenuOverflow ? "overflow-x-auto lg:overflow-visible" : "overflow-x-auto")}>
        <table className={cn("w-full border-collapse text-200", className)} {...props}>
          {children}
        </table>
      </div>
      {foot}
    </div>
  );
}

const headerCellClassName = [
  "border-b border-border bg-muted px-(--box-padding) py-(--box-padding-sm)",
  "text-left text-caption leading-tight font-medium tracking-caps whitespace-nowrap uppercase",
  "text-muted-foreground",
].join(" ");

export function TableHeaderCell({ className, ...props }: ThHTMLAttributes<HTMLTableCellElement>) {
  return <th className={cn(headerCellClassName, className)} {...props} />;
}

export type SortDirection = "asc" | "desc";

/**
 * A sortable column heading (design-guide.html → Tables & grids → Standard
 * capabilities): one column sorts at a time, the active header shows its direction,
 * and `aria-sort` announces it. The whole heading is the button, so the target is the
 * cell rather than a glyph beside it.
 */
export function SortableHeaderCell({
  active,
  direction,
  onSort,
  align = "start",
  className,
  children,
  ...props
}: Omit<ThHTMLAttributes<HTMLTableCellElement>, "align"> & {
  active: boolean;
  direction: SortDirection;
  onSort: () => void;
  /** "end" for a column whose values sit at the right, such as dates. */
  align?: "start" | "end";
}) {
  return (
    <th
      aria-sort={active ? (direction === "asc" ? "ascending" : "descending") : "none"}
      className={cn(headerCellClassName, "p-0", className)}
      {...props}
    >
      <button
        type="button"
        onClick={onSort}
        className={cn(
          "flex w-full cursor-pointer items-center gap-1 bg-transparent",
          "px-(--box-padding) py-(--box-padding-sm)",
          align === "end" ? "justify-end text-right" : "text-left",
          "font-medium tracking-caps uppercase transition-colors duration-fast ease-standard",
          active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
        )}
      >
        {children}
        {/* Decorative: `aria-sort` on the cell already carries this to assistive tech. */}
        <span aria-hidden className={cn("text-caption", !active && "invisible")}>
          {direction === "asc" ? "↑" : "↓"}
        </span>
      </button>
    </th>
  );
}

export function TableCell({ className, ...props }: TdHTMLAttributes<HTMLTableCellElement>) {
  return (
    <td
      className={cn(
        "border-b border-border px-(--box-padding) py-(--box-padding-sm)",
        "align-middle leading-tight",
        className,
      )}
      {...props}
    />
  );
}

/** Last row's cells lose their divider — the wrapper's border closes the table. */
export function TableBody({ className, ...props }: HTMLAttributes<HTMLTableSectionElement>) {
  return <tbody className={cn("[&>tr:last-child>td]:border-b-0", className)} {...props} />;
}

/** The quiet second line inside a cell (design/app.css `td .subrow`). */
export function SubRow({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span className={cn("mt-1 block text-caption text-muted-foreground", className)} {...props} />
  );
}

export function TableToolbar({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border",
        "px-(--box-padding) py-2",
        className,
      )}
      {...props}
    />
  );
}

/**
 * The bar a table shows while some rows are selected (design-guide.html → Tables &
 * grids → Standard capabilities: selection): how many, a way to clear, and the actions
 * that apply to them. `message` is where a batch action reports what failed.
 *
 * The bar takes the toolbar's place instead of adding a row above the table, so ticking
 * a box never moves the rows under the pointer. Both share one grid cell, so the slot
 * keeps the taller one's height at every width. While shown, the slot pins to the top
 * of the scrolling page, so the batch actions stay in reach when the ticked rows are far
 * down a long list. On a phone the bar floats at the bottom of the screen instead, under
 * the thumb, and the toolbar stays where it is; `--floating-bar-clearance` keeps the
 * page's last rows and the toasts clear of it (styles/globals.css).
 *
 * The bar settles in over the toolbar as it fades, and leaves the same way. It is not a
 * Radix part, so it keeps its content while it leaves, until its animation ends.
 *
 * The count's element stays mounted while nothing is selected, empty and visually
 * hidden, so it is already a live region when the bar appears and the first selection
 * is announced (apps/lora-studio/web/CLAUDE.md "State announcement").
 */
export function TableSelectionBar({
  count,
  toolbar,
  onClear,
  lead,
  message,
  children,
}: {
  count: number;
  /** The table's toolbar, which the bar covers while rows are selected. */
  toolbar: ReactNode;
  onClear: () => void;
  /** Sits before the count, such as a select-all box where the header row is hidden. */
  lead?: ReactNode;
  message?: ReactNode;
  /** The batch actions. */
  children?: ReactNode;
}) {
  const shown = count > 0;
  const [wasShown, setWasShown] = useState(shown);
  const [closing, setClosing] = useState(false);
  const [lastCount, setLastCount] = useState(count);
  if (shown !== wasShown) {
    setWasShown(shown);
    setClosing(!shown);
  }
  if (shown && count !== lastCount) setLastCount(count);

  // Where no animation runs (reduced to none, or a test DOM) no animationend will come.
  const barRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!closing || !barRef.current) return;
    const { animationName } = getComputedStyle(barRef.current);
    if (!animationName || animationName === "none") setClosing(false);
  }, [closing]);

  const drawn = shown || closing;
  return (
    <div className={cn("grid", shown && "sm:sticky sm:top-[0px] sm:z-chrome")}>
      {/* Hidden, not unmounted: it keeps the slot's height and the search field's state.
          Its fade ends hidden, so it also leaves the tab order. */}
      <div
        className={cn(
          "col-start-1 row-start-1",
          shown && "sm:animate-toolbar-out",
          closing && "sm:animate-toolbar-in",
        )}
      >
        {toolbar}
      </div>
      <div
        ref={barRef}
        data-selection-bar={shown ? "open" : closing ? "closed" : undefined}
        inert={closing || undefined}
        onAnimationEnd={(event) => {
          if (closing && event.target === event.currentTarget) setClosing(false);
        }}
        className={cn(
          "col-start-1 row-start-1",
          drawn
            ? cn(
                "flex flex-wrap items-center gap-x-3 gap-y-2 rounded-t-2 border-b border-border bg-muted px-(--box-padding) py-2 shadow-1",
                "max-sm:fixed max-sm:inset-x-(--gutter-screen) max-sm:bottom-[calc(var(--spacing-3)+env(safe-area-inset-bottom))] max-sm:z-chrome",
                "max-sm:rounded-3 max-sm:border max-sm:bg-card max-sm:shadow-2",
                shown
                  ? "animate-bar-in max-sm:animate-bar-in-below"
                  : "pointer-events-none animate-bar-out max-sm:animate-bar-out-below",
              )
            : // Empty but still covering the toolbar, so it must let clicks through.
              "pointer-events-none",
        )}
      >
        {drawn ? lead : null}
        <span role="status" className={shown ? "text-200 font-medium" : "sr-only"}>
          {shown ? tCount("table.selected", count) : ""}
        </span>
        {drawn ? (
          <>
            {/* The leaving bar still shows its last count, outside the live region. */}
            {closing ? (
              <span aria-hidden className="text-200 font-medium">
                {tCount("table.selected", lastCount)}
              </span>
            ) : null}
            <Button variant="ghost" size="sm" onClick={onClear}>
              {t("table.selection_clear")}
            </Button>
            <span className="ml-auto flex flex-wrap gap-2">{children}</span>
            {message && shown ? <div className="basis-full">{message}</div> : null}
          </>
        ) : null}
      </div>
    </div>
  );
}

export function TableFoot({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border",
        "px-(--box-padding) py-2 text-caption text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}
