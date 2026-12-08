import { useCallback, useMemo, useState } from "react";

import { DEFAULT_PAGE_SIZE, PAGE_SIZES } from "@/components/molecules/Pagination";
import { usePathname, useRouter, useSearchParams } from "@/lib/navigation";
import type { WorkflowListStatus, WorkflowSortField } from "@/services/workflows";
import { WORKFLOW_LIST_STATUSES, WORKFLOW_SORT_FIELDS } from "@/services/workflows";

/**
 * Home's table view state. Search, the status filter, sort, and page live in the URL, because a
 * user expects a link, a refresh, and the back button to preserve them
 * (apps/lora-studio/web/CLAUDE.md → "Shareable state lives in the URL"). Page size is a
 * per-user preference rather than part of the view someone would share, so it persists
 * locally instead (design-guide.html → Tables & grids → User preferences).
 */
const PAGE_SIZE_KEY = "workflows-table.page-size";

export type SortOrder = "asc" | "desc";

/** Every table declares a default sort; Home reads by what changed last. */
const DEFAULT_SORT: WorkflowSortField = "updated_at";
const DEFAULT_DIRECTION: SortOrder = "desc";

function readStoredPageSize() {
  if (typeof window === "undefined") return DEFAULT_PAGE_SIZE;
  const stored = Number(window.localStorage.getItem(PAGE_SIZE_KEY));
  return PAGE_SIZES.includes(stored as (typeof PAGE_SIZES)[number]) ? stored : DEFAULT_PAGE_SIZE;
}

function isStatus(value: string | null): value is WorkflowListStatus {
  return value !== null && (WORKFLOW_LIST_STATUSES as readonly string[]).includes(value);
}

function isSortField(value: string | null): value is WorkflowSortField {
  return value !== null && (WORKFLOW_SORT_FIELDS as readonly string[]).includes(value);
}

export function useWorkflowsTableState() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [pageSize, setPageSize] = useState(readStoredPageSize);

  const search = params.get("q") ?? "";
  const status = isStatus(params.get("status")) ? (params.get("status") as WorkflowListStatus) : null;
  const sortBy = isSortField(params.get("sort")) ? (params.get("sort") as WorkflowSortField) : DEFAULT_SORT;
  const sortOrder: SortOrder = params.get("dir") === "asc" ? "asc" : DEFAULT_DIRECTION;
  const page = Math.max(1, Number(params.get("page")) || 1);

  // `replace`, not `push`: refining a filter is one view, not a stack of history
  // entries to back out of one keystroke at a time. `scroll: false` keeps the rows
  // where they are while the toolbar is used.
  const write = useCallback(
    (changes: Record<string, string | null>) => {
      const next = new URLSearchParams(params);
      for (const [key, value] of Object.entries(changes)) {
        if (value === null || value === "") next.delete(key);
        else next.set(key, value);
      }
      const query = next.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    },
    [params, pathname, router],
  );

  return useMemo(
    () => ({
      search,
      status,
      sortBy,
      sortOrder,
      page,
      pageSize,
      /** Any active filter — what the empty state and the footer count branch on. */
      isFiltered: search !== "" || status !== null,
      // A new search or sort invalidates the current page number: staying on page 4 of
      // a result set that now has one page would render an empty table.
      setSearch: (value: string) => write({ q: value || null, page: null }),
      setStatus: (value: WorkflowListStatus | null) => write({ status: value, page: null }),
      toggleSort: (field: WorkflowSortField) =>
        write({
          sort: field,
          dir: field === sortBy && sortOrder === "asc" ? "desc" : "asc",
          page: null,
        }),
      setPage: (value: number) => write({ page: value === 1 ? null : String(value) }),
      setPageSize: (value: number) => {
        setPageSize(value);
        window.localStorage.setItem(PAGE_SIZE_KEY, String(value));
        write({ page: null });
      },
      clearFilters: () => write({ q: null, status: null, page: null }),
    }),
    [search, status, sortBy, sortOrder, page, pageSize, write],
  );
}
