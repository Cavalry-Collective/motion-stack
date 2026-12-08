import { Button } from "@/components/atoms/Button";
import { Select } from "@/components/atoms/Select";
import { t } from "@/i18n";
import { cn } from "@/lib/cn";

/**
 * A table's footer: page size · count · pages (design-guide.html → Tables & grids →
 * Anatomy). Work tables page rather than infinite-scroll, and the count keeps the
 * unfiltered total on screen while a filter is active, so a filtered table never looks
 * complete.
 */
export const PAGE_SIZES = [10, 25, 50, 100] as const;

export const DEFAULT_PAGE_SIZE = 25;

/** How many numbered pages surround the current one before the list elides. */
const WINDOW = 2;

function pageWindow(page: number, pageCount: number) {
  const first = Math.max(1, Math.min(page - WINDOW, pageCount - WINDOW * 2));
  const last = Math.min(pageCount, Math.max(page + WINDOW, WINDOW * 2 + 1));
  const pages = [];
  for (let n = first; n <= last; n += 1) pages.push(n);
  return pages;
}

export function Pagination({
  page,
  pageSize,
  totalRecords,
  unfilteredTotal,
  onPageChange,
  onPageSizeChange,
  refreshing = false,
  className,
}: {
  page: number;
  pageSize: number;
  totalRecords: number;
  /** The total before filtering — only present while a filter is active. */
  unfilteredTotal?: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  /** New results are on their way, so the range on screen is about to be wrong. */
  refreshing?: boolean;
  className?: string;
}) {
  const pageCount = Math.max(1, Math.ceil(totalRecords / pageSize));
  const from = totalRecords === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, totalRecords);
  const filtered = unfilteredTotal !== undefined && unfilteredTotal !== totalRecords;

  return (
    <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-2", className)}>
      <label className="flex items-center gap-2 whitespace-nowrap">
        {t("table.rows_per_page")}
        <Select
          size="sm"
          value={pageSize}
          onChange={(event) => onPageSizeChange(Number(event.target.value))}
          className="w-auto"
        >
          {PAGE_SIZES.map((size) => (
            <option key={size} value={size}>
              {size}
            </option>
          ))}
        </Select>
      </label>

      <p className="m-0" role="status">
        {refreshing ? (
          t("table.searching")
        ) : filtered && totalRecords === 0 ? (
          // "0–0 of 0 · filtered from 9" read as a fault; a plain count reads as a result.
          t("table.none_of", { total: unfilteredTotal })
        ) : (
          <>
            {t("table.range", { from, to, total: totalRecords })}
            {filtered ? ` · ${t("table.filtered_from", { total: unfilteredTotal })}` : null}
          </>
        )}
      </p>

      {pageCount > 1 ? (
        <nav aria-label={t("table.pagination_label")} className="ml-auto flex items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            disabled={page <= 1}
            onClick={() => onPageChange(page - 1)}
            aria-label={t("table.previous_page")}
          >
            ‹
          </Button>
          {pageWindow(page, pageCount).map((n) => (
            <Button
              key={n}
              size="sm"
              // Selected, as a chip or segment is, rather than filled red: the view's one
              // red control is its main action.
              variant={n === page ? "secondary" : "ghost"}
              className="aria-[current=page]:bg-accent"
              aria-current={n === page ? "page" : undefined}
              aria-label={t("table.go_to_page", { page: n })}
              onClick={() => onPageChange(n)}
            >
              {n}
            </Button>
          ))}
          <Button
            size="sm"
            variant="ghost"
            disabled={page >= pageCount}
            onClick={() => onPageChange(page + 1)}
            aria-label={t("table.next_page")}
          >
            ›
          </Button>
        </nav>
      ) : null}
    </div>
  );
}
