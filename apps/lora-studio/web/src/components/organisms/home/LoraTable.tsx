import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { SearchX } from "lucide-react";

import { Button } from "@/components/atoms/Button";
import { Checkbox } from "@/components/atoms/Checkbox";
import { Input } from "@/components/atoms/Input";
import { Skeleton, SkeletonLine } from "@/components/atoms/Skeleton";
import { Thumb } from "@/components/atoms/Thumb";
import {
  DataTable,
  SortableHeaderCell,
  SubRow,
  TableBody,
  TableCell,
  TableFoot,
  TableHeaderCell,
  TableSelectionBar,
  TableToolbar,
} from "@/components/molecules/DataTable";
import { useConfirm } from "@/components/molecules/ConfirmDialog";
import { EmptyState } from "@/components/molecules/EmptyState";
import { ErrorState } from "@/components/molecules/ErrorState";
import { Pagination } from "@/components/molecules/Pagination";
import { SearchInput } from "@/components/molecules/SearchInput";
import { SegmentedControl } from "@/components/molecules/SegmentedControl";
import { useToast } from "@/components/molecules/Toast";
import { formatList, t, tCount } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { cn } from "@/lib/cn";
import { errorCorrelationId, errorMessage } from "@/lib/error-message";
import { formatDateTime } from "@/lib/format-date";
import { Link, useRouter, useTransitioningTo } from "@/lib/navigation";
import { routes } from "@/lib/routes";
import { forgetCached } from "@/lib/resource-cache";
import { useNow } from "@/lib/use-now";
import { useResource } from "@/lib/use-resource";
import { runViewTransition } from "@/lib/view-transition";
import { workflowFamilyLabel, workflowTypeLabel } from "@/lib/workflow-labels";
import { ApiError, NETWORK_ERROR_CODE } from "@/services/api-error";
import { rerunJob, terminateJob } from "@/services/jobs";
import { deleteWorkflow, duplicateWorkflow, listWorkflows, updateWorkflow } from "@/services/workflows";
import type { WorkflowListItem, WorkflowListStatus, WorkflowSortField } from "@/services/workflows";
import { useJobsInFlight } from "@/store/jobs";

import { StackMark } from "../chrome/StackMark";
import { stageForStep } from "../studio/stage-model";
import { warmWorkflow, workflowCacheKey } from "../studio/workflow-cache";
import { activityByWorkflow } from "./activity-model";
import { ActivityCell } from "./ActivityCell";
import { LoraRowMenu } from "./LoraRowMenu";
import { useWorkflowsTableState } from "./use-table-state";

type Filter = "all" | WorkflowListStatus;

/** How often the time left recounts between job polls. */
const CLOCK_MS = 30_000;

/** A fresh answer faster than this lands without the list ever looking busy. */
const REFRESHING_DELAY_MS = 300;

/**
 * Home's LoRA table (specs/010-redesign US5, FR-024 to FR-026; design/studio-redesign.html
 * → Home): every LoRA with its thumbnail, name and trigger word, type, model, what it is
 * doing now, and when it changed, with search and an All / In progress / Published
 * filter. Every action is in the row's menu. Activity comes from the jobs list the
 * header already polls (store/jobs.tsx), so Home adds no poll of its own.
 *
 * `onFirstRunChange` tells the page when there are no LoRAs at all, so the page can drop
 * its own New LoRA button while the empty state offers the same one.
 */
export function LoraTable({ onFirstRunChange }: { onFirstRunChange?: (firstRun: boolean) => void }) {
  const router = useRouter();
  const showToast = useToast();
  const table = useWorkflowsTableState();
  const { jobs, reload: reloadJobs } = useJobsInFlight();
  const now = useNow(CLOCK_MS);
  const [busy, setBusy] = useState<{ id: string; action: RowAction } | null>(null);
  const [failure, setFailure] = useState<RowFailure | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const { confirm } = useConfirm();
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const [batchDeletingIds, setBatchDeletingIds] = useState<ReadonlySet<string>>(new Set());
  const [batchFailure, setBatchFailure] = useState<BatchFailure | null>(null);

  const { search, status: statusFilter, sortBy, sortOrder, page, pageSize } = table;
  // A selection belongs to the rows on screen, so a new page, search, filter or sort
  // starts empty. Reset during render, as React advises for state derived from props.
  const viewKey = JSON.stringify([search, statusFilter, sortBy, sortOrder, page, pageSize]);
  const [selectionViewKey, setSelectionViewKey] = useState(viewKey);
  if (viewKey !== selectionViewKey) {
    setSelectionViewKey(viewKey);
    setSelectedIds(new Set());
    setBatchFailure(null);
  }
  const load = useCallback(
    (signal: AbortSignal) =>
      listWorkflows(
        { q: search || undefined, status: statusFilter ?? undefined, page, recordsPerPage: pageSize, sortBy, sortOrder },
        { signal },
      ),
    [search, statusFilter, page, pageSize, sortBy, sortOrder],
  );
  const { status, data, error, isRefreshing, isStale, reload } = useResource(load, {
    cacheKey: `workflows:${JSON.stringify([search, statusFilter, page, pageSize, sortBy, sortOrder])}`,
  });
  const showRefreshing = useDelayedFlag(isRefreshing && status === "ready", REFRESHING_DELAY_MS);
  const activity = activityByWorkflow(jobs, now);

  // The reload after a delete draws inside a view transition, so the deleted rows slide
  // out and the rest close the gap (styles/globals.css). Every other answer draws at once.
  const [drawn, setDrawn] = useState(data);
  const [deleteLanding, setDeleteLanding] = useState(false);
  if (data !== drawn && !deleteLanding) setDrawn(data);
  useEffect(() => {
    if (!deleteLanding || data === drawn) return;
    runViewTransition(() => {
      setDrawn(data);
      setDeleteLanding(false);
    });
  }, [deleteLanding, data, drawn]);

  // The rows settle in, top first, only when they replace the loading skeleton. A stored
  // list, a refresh, a new page, sort or search draws still, so a repeat visit stays calm.
  const [previousStatus, setPreviousStatus] = useState(status);
  const [rowsEnter, setRowsEnter] = useState(false);
  if (status !== previousStatus) {
    setPreviousStatus(status);
    setRowsEnter(previousStatus === "loading" && status === "ready" && (data?.data.length ?? 0) > 0);
  }

  const rows = drawn?.data ?? [];
  const totalRecords = drawn?.totalRecords ?? 0;
  // A page number past the end (the last row on the last page deleted, or an old link)
  // goes to the last real page, rather than an empty page that reads as no LoRAs at all.
  const lastPage = Math.max(1, Math.ceil(totalRecords / pageSize));
  const pastLastPage = status === "ready" && rows.length === 0 && totalRecords > 0 && page > lastPage;
  const { setPage } = table;
  useEffect(() => {
    if (pastLastPage) setPage(lastPage);
  }, [pastLastPage, lastPage, setPage]);

  // While a filter is on, `totalRecords` counts matches; `unfilteredTotal` counts every LoRA.
  const firstRun = status === "ready" && !table.isFiltered && (drawn?.unfilteredTotal ?? totalRecords) === 0;
  useEffect(() => {
    onFirstRunChange?.(firstRun);
  }, [firstRun, onFirstRunChange]);

  /**
   * Runs one row action. While it runs the row fades and says what it is doing; a failure
   * stays on the row, naming the action, with a way to try again, rather than a toast
   * far from the row that is gone in seconds.
   */
  async function act(row: WorkflowListItem, action: RowAction, run: () => Promise<string>) {
    if (busy?.id === row.id) return;
    setFailure((current) => (current?.id === row.id ? null : current));
    setBusy({ id: row.id, action });
    try {
      showToast(await run());
    } catch (cause) {
      const offline = cause instanceof ApiError && cause.code === NETWORK_ERROR_CODE;
      setFailure({
        id: row.id,
        message: offline ? t("error.offline") : t(FAILED_COPY[action]),
        retry: () => void act(row, action, run),
      });
      focusRowMenu(row.id);
    } finally {
      setBusy(null);
    }
  }

  /**
   * Every other stored view of the list (another filter, search or page) and each deleted
   * LoRA's stored detail would still draw the deleted rows, so they are forgotten and
   * load fresh. This view keeps its rows until its own reload lands.
   */
  function forgetDeleted(ids: Iterable<string>) {
    forgetCached("workflows:");
    for (const id of ids) forgetCached(workflowCacheKey(id));
  }

  function focusSearch() {
    setTimeout(() => document.querySelector<HTMLElement>("input[type='search']")?.focus(), 0);
  }

  function focusRowMenu(id: string) {
    setTimeout(() => document.querySelector<HTMLElement>(`[data-lora="${id}"] [aria-haspopup="menu"]`)?.focus(), 0);
  }

  /**
   * Puts keyboard focus back on a row's name once React has drawn it. Rename and Delete
   * both remove the element that had focus, which otherwise drops the user at the top of
   * the document (apps/lora-studio/web/CLAUDE.md "Move focus deliberately").
   */
  function focusRowName(id: string | undefined) {
    if (!id) return;
    setTimeout(() => document.querySelector<HTMLElement>(`[data-lora="${id}"] a`)?.focus(), 0);
  }

  async function rename(row: WorkflowListItem, name: string, refocus: boolean) {
    setRenamingId(null);
    if (refocus) focusRowName(row.id);
    const trimmed = name.trim();
    if (!trimmed || trimmed === row.name) return;
    await act(row, "rename", async () => {
      await updateWorkflow(row.id, { name: trimmed });
      reload();
      return t("home.renamed", { name: trimmed });
    });
  }

  // A row deleted from its own menu, or gone after a reload, drops out of the selection.
  const selectedRows = rows.filter((row) => selectedIds.has(row.id));
  const batchDeleting = batchDeletingIds.size > 0;
  const allSelected = rows.length > 0 && selectedRows.length === rows.length;

  function toggleRow(id: string, selected: boolean) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (selected) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function toggleAll() {
    setSelectedIds(allSelected ? new Set() : new Set(rows.map((row) => row.id)));
  }

  function clearSelection() {
    setSelectedIds(new Set());
    setBatchFailure(null);
    // Clear goes with the bar; the toolbar it uncovers takes the keyboard.
    focusSearch();
  }

  async function confirmDeleteSelected() {
    // In the order they were ticked, so the confirm starts with the first one picked.
    const targets = [...selectedIds].flatMap((id) => selectedRows.find((row) => row.id === id) ?? []);
    const unnamed = targets.length - BATCH_NAMES_SHOWN;
    const confirmed = await confirm({
      title: tCount("home.batch_delete_confirm", targets.length),
      // The ticked rows may be out of sight behind the dialog, so it names them.
      body: (
        <ul className="m-0 grid list-disc gap-1 pl-4 [overflow-wrap:anywhere]">
          {targets.slice(0, BATCH_NAMES_SHOWN).map((target) => (
            <li key={target.id}>{target.name}</li>
          ))}
          {unnamed > 0 ? <li>{t("home.batch_delete_more", { count: unnamed })}</li> : null}
        </ul>
      ),
      confirmLabel: tCount("home.batch_delete_action", targets.length),
      cancelLabel: t("home.keep"),
    });
    if (confirmed) await deleteRows(targets);
  }

  /**
   * Deletes each LoRA through the same endpoint as the row menu, one at a time, so the
   * server never sees a burst and the outcome of each is known. Rows that fail stay
   * selected, so Try again acts on exactly those.
   */
  async function deleteRows(targets: WorkflowListItem[]) {
    if (batchDeleting || targets.length === 0) return;
    const targetIds = new Set(targets.map((target) => target.id));
    // Where the keyboard goes once the deleted rows and the bar are gone.
    const survivor = rows.find((row) => !targetIds.has(row.id));
    setBatchFailure(null);
    setBatchDeletingIds(targetIds);
    const failed: WorkflowListItem[] = [];
    let offline = false;
    for (const target of targets) {
      try {
        await deleteWorkflow(target.id);
      } catch (cause) {
        failed.push(target);
        offline ||= cause instanceof ApiError && cause.code === NETWORK_ERROR_CODE;
      }
    }
    setBatchDeletingIds(new Set());
    const deletedIds = targets.filter((target) => !failed.includes(target)).map((target) => target.id);
    if (deletedIds.length > 0) {
      forgetDeleted(deletedIds);
      setDeleteLanding(true);
    }
    reload();
    reloadJobs();
    if (failed.length === 0) {
      setSelectedIds(new Set());
      showToast(tCount("home.batch_deleted", targets.length));
      if (survivor) focusRowName(survivor.id);
      else focusSearch();
      return;
    }
    setSelectedIds(new Set(failed.map((row) => row.id)));
    setBatchFailure({ rows: failed, deleted: targets.length - failed.length, total: targets.length, offline });
    // Try again unmounts as it restarts, so the keyboard waits on the bar's Delete.
    setTimeout(() => document.querySelector<HTMLElement>("[data-batch-delete]")?.focus(), 0);
  }

  function batchFailureMessage(failure: BatchFailure): string {
    const names = formatList(failure.rows.map((row) => t("home.quoted_name", { name: row.name })));
    const outcome =
      failure.deleted > 0
        ? t("home.batch_delete_partial", { deleted: failure.deleted, total: failure.total, names })
        : t("home.batch_delete_failed", { names });
    return failure.offline ? `${outcome} ${t("error.offline")}` : outcome;
  }

  const filter: Filter = statusFilter ?? "all";
  const toolbar = (
    <TableToolbar>
      <SearchInput
        className="max-sm:basis-full"
        value={search}
        onChange={table.setSearch}
        label={t("home.search_label")}
        placeholder={t("home.search_placeholder")}
      />
      <SegmentedControl<Filter>
        size="sm"
        label={t("home.filter_label")}
        value={filter}
        onValueChange={(next) => table.setStatus(next === "all" ? null : next)}
        options={[
          { value: "all", label: t("home.filter_all") },
          { value: "in_progress", label: t("home.filter_in_progress") },
          { value: "published", label: t("home.filter_published") },
        ]}
      />
    </TableToolbar>
  );

  // Every state draws the same top bar, so the search field is never remounted (and its
  // focus never lost) when the table swaps between rows and the loading skeleton.
  const topBar = (
    <TableSelectionBar
      count={selectedRows.length}
      toolbar={toolbar}
      onClear={clearSelection}
      // The header row is hidden on a phone, so its select-all moves into the bar.
      lead={
        <span className="sm:hidden">
          <SelectAllBox allSelected={allSelected} someSelected={selectedRows.length > 0} disabled={batchDeleting} onToggle={toggleAll} />
        </span>
      }
      message={
        batchFailure ? (
          <span role="alert" className="flex flex-wrap items-baseline gap-x-2 text-200 text-destructive">
            {batchFailureMessage(batchFailure)}
            <Button variant="link" size="inline" className={RETRY_CLASS} onClick={() => void deleteRows(batchFailure.rows)}>
              {t("error.retry")}
            </Button>
          </span>
        ) : null
      }
    >
      <Button
        data-batch-delete
        variant="destructive"
        size="sm"
        busy={batchDeleting}
        onClick={() => void confirmDeleteSelected()}
      >
        {t("home.delete")}
      </Button>
    </TableSelectionBar>
  );
  const head = <LoraTableHead sortBy={sortBy} sortOrder={sortOrder} onSort={table.toggleSort} />;
  const readyHead = (
    <LoraTableHead
      sortBy={sortBy}
      sortOrder={sortOrder}
      onSort={table.toggleSort}
      selectAll={
        rows.length > 0 ? (
          <SelectAllBox allSelected={allSelected} someSelected={selectedRows.length > 0} disabled={batchDeleting} onToggle={toggleAll} />
        ) : null
      }
    />
  );

  if (status === "loading" || pastLastPage) {
    return (
      <DataTable toolbar={topBar} className={TABLE_CLASS}>
        <caption className="sr-only" role="status">
          {t("state.loading")}
        </caption>
        {head}
        <TableBody className={BODY_CLASS}>
          {Array.from({ length: 4 }, (_, index) => (
            <tr key={index} className={ROW_CLASS}>
              <TableCell className={CELL.select} />
              <TableCell className={CELL.thumb}>
                <Skeleton className="size-(--control-height)" />
              </TableCell>
              <TableCell className={CELL.name}>
                <SkeletonLine />
              </TableCell>
              <TableCell className={CELL.type}>
                <SkeletonLine />
              </TableCell>
              <TableCell className={CELL.model}>
                <SkeletonLine />
              </TableCell>
              <TableCell className={CELL.activity}>
                <SkeletonLine />
              </TableCell>
              <TableCell className={CELL.updated}>
                <SkeletonLine />
              </TableCell>
              <TableCell className={CELL.actions} />
            </tr>
          ))}
        </TableBody>
      </DataTable>
    );
  }

  if (status === "error") {
    return (
      <DataTable toolbar={topBar} className={TABLE_CLASS}>
        {head}
        <TableBody className={BODY_CLASS}>
          <tr className={WIDE_ROW_CLASS}>
            <TableCell colSpan={COLUMN_COUNT} className={WIDE_CELL_CLASS}>
              <ErrorState title={errorMessage(error, "home.load_error")} correlationId={errorCorrelationId(error)} onRetry={reload} />
            </TableCell>
          </tr>
        </TableBody>
      </DataTable>
    );
  }

  if (firstRun) return <FirstRunState />;

  const searchOnly = search !== "" && statusFilter === null;

  return (
    <DataTable
      allowMenuOverflow
      toolbar={topBar}
      className={TABLE_CLASS}
      aria-busy={showRefreshing || undefined}
      foot={
        <TableFoot>
          <Pagination
            page={page}
            pageSize={pageSize}
            totalRecords={totalRecords}
            unfilteredTotal={drawn?.unfilteredTotal}
            onPageChange={table.setPage}
            onPageSizeChange={table.setPageSize}
            refreshing={showRefreshing}
            className="w-full"
          />
        </TableFoot>
      }
    >
      {readyHead}
      <TableBody
        // Stored rows may have changed since they were stored, so they cannot be opened
        // or selected until the refresh lands (lib/stale-hold.tsx). Only the rows: the
        // toolbar stays live, or typing a search would lose the field's focus.
        inert={isStale}
        className={cn(BODY_CLASS, "transition-opacity duration-(--duration-fast) ease-standard", showRefreshing && "opacity-50")}
        onAnimationEnd={(event) => {
          if (event.target === event.currentTarget.lastElementChild) setRowsEnter(false);
        }}
      >
        {rows.length === 0 ? (
          <tr className={WIDE_ROW_CLASS}>
            <TableCell colSpan={COLUMN_COUNT} className={WIDE_CELL_CLASS}>
              <EmptyState
                icon={SearchX}
                title={search ? t("home.no_results_query", { query: search }) : t("home.no_results")}
                action={<Button onClick={table.clearFilters}>{searchOnly ? t("table.search_clear") : t("home.clear")}</Button>}
              />
            </TableCell>
          </tr>
        ) : (
          rows.map((row, index) => {
            const href = routes.studioStage(row.id, stageForStep(row.currentStep));
            const rowActivity = activity.get(row.id);
            const rowBusy = busy?.id === row.id ? busy.action : batchDeletingIds.has(row.id) ? "delete" : null;
            const rowFailure = failure?.id === row.id ? failure : null;
            const rowSelected = selectedIds.has(row.id);
            // Every cell but Activity fades while an action runs; Activity says which.
            const fade = rowBusy ? "opacity-50" : undefined;
            return (
              // The whole row opens the LoRA, but the name stays a real link: it is what
              // keyboard and screen-reader users reach, and what middle-click opens.
              <tr
                key={row.id}
                data-lora={row.id}
                aria-busy={rowBusy ? true : undefined}
                className={cn(
                  ROW_CLASS,
                  "cursor-pointer",
                  rowSelected && cn("bg-accent", SELECTED_BAR.phone),
                  rowsEnter && ROW_ENTER_CLASS,
                )}
                style={
                  {
                    "--lora-row-name": `lora-row-${row.id}`,
                    "--row-index": Math.min(index, ROW_STAGGER_CAP),
                  } as CSSProperties
                }
                // Pointing at a row, or tabbing to its link, is the moment before opening it.
                onPointerEnter={() => warmWorkflow(row.id)}
                onFocus={() => warmWorkflow(row.id)}
                onClick={(event) => {
                  if ((event.target as HTMLElement).closest("a, button, input, label, [role='menuitem']")) return;
                  if (window.getSelection()?.toString()) return;
                  router.push(href, { viewTransition: true });
                }}
              >
                <TableCell className={cn(CELL.select, rowSelected && SELECTED_BAR.table)}>
                  <label className={TOUCH_BOX_CLASS}>
                    <Checkbox
                      className="size-(--icon-size-sm)"
                      checked={rowSelected}
                      disabled={batchDeleting}
                      onChange={(event) => toggleRow(row.id, event.target.checked)}
                    />
                    <span className="sr-only">{t("table.select_row", { name: row.name })}</span>
                  </label>
                </TableCell>
                <TableCell className={cn(CELL.thumb, fade)}>
                  <Thumb ratio="square" tone={row.thumbnailUrl ? "plain" : "a"} className="size-(--control-height)">
                    {row.thumbnailUrl ? <img src={row.thumbnailUrl} alt="" className="h-full w-full object-cover" /> : null}
                  </Thumb>
                </TableCell>
                <TableCell className={cn(CELL.name, fade)}>
                  {renamingId === row.id ? (
                    <RenameField
                      name={row.name}
                      onDone={(name, refocus) => void rename(row, name, refocus)}
                      onCancel={() => {
                        setRenamingId(null);
                        focusRowName(row.id);
                      }}
                    />
                  ) : (
                    // Neutral, so on this screen red means only a failure.
                    <LoraNameLink href={href} name={row.name} />
                  )}
                  {row.triggerWord ? <SubRow className="font-mono">{row.triggerWord}</SubRow> : null}
                  {/* Below `sm` the type and updated columns fold into the name cell. */}
                  <SubRow className="sm:hidden">
                    {t("home.row_summary", { type: workflowTypeLabel(row.type), date: formatDateTime(row.updatedAt) })}
                  </SubRow>
                </TableCell>
                <TableCell className={cn(CELL.type, fade)}>
                  {workflowTypeLabel(row.type)}
                  {/* Below `lg` the model column folds in under the type, so the name keeps room. */}
                  <SubRow className="lg:hidden">{row.family ? workflowFamilyLabel(row.family) : "—"}</SubRow>
                </TableCell>
                <TableCell className={cn(CELL.model, fade)}>{row.family ? workflowFamilyLabel(row.family) : "—"}</TableCell>
                <TableCell className={CELL.activity}>
                  {rowBusy ? (
                    <span className="text-200 text-muted-foreground">{t(BUSY_COPY[rowBusy])}</span>
                  ) : rowFailure ? (
                    <span role="alert" className="flex flex-wrap items-baseline gap-x-2 text-200 text-destructive">
                      {rowFailure.message}
                      <Button
                        variant="link"
                        size="inline"
                        className={RETRY_CLASS}
                        onClick={() => {
                          // The button goes as the action restarts; focus waits on the row's menu.
                          focusRowMenu(row.id);
                          rowFailure.retry();
                        }}
                      >
                        {t("error.retry")}
                      </Button>
                    </span>
                  ) : (
                    <ActivityCell activity={rowActivity} />
                  )}
                </TableCell>
                <TableCell className={cn(CELL.updated, "text-right text-caption text-muted-foreground", fade)}>
                  {formatDateTime(row.updatedAt)}
                </TableCell>
                <TableCell className={cn(CELL.actions, "text-right", fade)}>
                  <LoraRowMenu
                    name={row.name}
                    href={href}
                    activity={rowActivity}
                    busy={rowBusy !== null}
                    onRename={() => setRenamingId(row.id)}
                    onDuplicate={() =>
                      void act(row, "duplicate", async () => {
                        const copy = await duplicateWorkflow(row.id);
                        reload();
                        return t("home.duplicated", { name: copy.name });
                      })
                    }
                    onStop={() =>
                      void act(row, "stop", async () => {
                        if (rowActivity) await terminateJob(rowActivity.job.id);
                        reloadJobs();
                        return t("home.stopped");
                      })
                    }
                    onRetry={() =>
                      void act(row, "retry", async () => {
                        if (rowActivity) await rerunJob(rowActivity.job.id);
                        reloadJobs();
                        return t("home.retried");
                      })
                    }
                    onDelete={() => {
                      // The row that takes this one's place, or the one above at the end.
                      const neighbour = rows[index + 1] ?? rows[index - 1];
                      void act(row, "delete", async () => {
                        await deleteWorkflow(row.id);
                        forgetDeleted([row.id]);
                        setDeleteLanding(true);
                        reload();
                        reloadJobs();
                        focusRowName(neighbour?.id);
                        return t("home.deleted", { name: row.name });
                      });
                    }}
                  />
                </TableCell>
              </tr>
            );
          })
        )}
      </TableBody>
    </DataTable>
  );
}

/** How many ticked names the delete confirm lists before "and N more". */
const BATCH_NAMES_SHOWN = 3;

/** Rows past the eighth arrive with it, so a long page settles in no longer than a short one. */
const ROW_STAGGER_CAP = 7;
const ROW_ENTER_CLASS =
  "animate-row-in [animation-delay:calc(var(--row-index)*var(--stagger-row))] motion-reduce:animate-none";

/**
 * A ticked row's leading bar, the guide's selected-state mark: the accent fill alone is
 * barely apart from the card. A table row cannot draw a shadow, so from `sm` up the first
 * cell carries it; on a phone the row is a grid and carries it itself.
 */
const SELECTED_BAR = {
  table: "sm:shadow-[inset_var(--border-2)_0_0_var(--foreground)]",
  phone: "max-sm:shadow-[inset_var(--border-2)_0_0_var(--foreground)]",
};

/** Select · thumbnail · name · type · model · activity · updated · menu. */
const COLUMN_COUNT = 8;

/*
 * Fixed layout with widths set once on the header, so the loading rows, the loaded rows
 * and a long name all share the same columns: the name takes what is left and wraps.
 * Below `lg` the model folds in under the type and activity narrows, or a tablet would
 * leave the name a sliver.
 *
 * Below `sm` a phone cannot fit eight columns, so each row stacks as a small card: the
 * checkbox and thumbnail on the left, the name, trigger word, type and date, and activity
 * in the middle, and the menu top right. The table elements turn into blocks and a grid
 * for it.
 */
const TABLE_CLASS = "table-fixed max-sm:block";
const BODY_CLASS = "max-sm:block";
const ROW_CLASS = cn(
  "max-sm:grid max-sm:grid-cols-[auto_var(--control-height)_1fr_auto] max-sm:gap-x-3 max-sm:gap-y-2",
  "max-sm:border-b max-sm:border-border max-sm:px-3 max-sm:py-2 max-sm:last:border-b-0",
);
/** A stacked cell drops its own padding and divider; the row carries them. */
const STACKED_CELL = "max-sm:border-b-0 max-sm:p-[0px]";
const CELL = {
  select: cn(STACKED_CELL, "relative max-sm:col-start-1 max-sm:row-span-2 max-sm:row-start-1"),
  thumb: cn(STACKED_CELL, "max-sm:col-start-2 max-sm:row-span-2 max-sm:row-start-1"),
  name: cn(STACKED_CELL, "[overflow-wrap:anywhere] max-sm:col-start-3 max-sm:row-start-1"),
  type: "max-sm:hidden",
  model: "max-lg:hidden",
  activity: cn(STACKED_CELL, "max-sm:col-start-3 max-sm:row-start-2 max-sm:empty:hidden"),
  updated: "whitespace-nowrap max-sm:hidden",
  actions: cn(STACKED_CELL, "max-sm:col-start-4 max-sm:row-start-1"),
};
/**
 * A checkbox's click area. From `sm` up it fills its whole cell, so a click beside the
 * box ticks the row instead of opening the LoRA; the cell must be `relative`. On a phone
 * the cell is sized by the box, so the area is a fingertip's worth on touch.
 */
const TOUCH_BOX_CLASS = cn(
  "relative grid cursor-pointer place-items-center pointer-coarse:min-h-(--touch-target-min) pointer-coarse:min-w-(--touch-target-min)",
  "sm:absolute sm:inset-[0px]",
);
/** Try again beside a failure: as tall as the buttons around it on touch. */
const RETRY_CLASS = "pointer-coarse:min-h-(--touch-target-min)";
/**
 * A message row that spans every column. On a phone the table is a block, so the row and
 * cell must be too, or they shrink to their content instead of filling the card.
 */
const WIDE_ROW_CLASS = "max-sm:block";
const WIDE_CELL_CLASS = "p-(--box-padding) max-sm:block";

type RowAction = "rename" | "duplicate" | "stop" | "retry" | "delete";
type RowFailure = { id: string; message: string; retry: () => void };
type BatchFailure = { rows: WorkflowListItem[]; deleted: number; total: number; offline: boolean };

/** Selects every row on the page, or clears them; "mixed" while only some are selected. */
function SelectAllBox({
  allSelected,
  someSelected,
  disabled,
  onToggle,
}: {
  allSelected: boolean;
  someSelected: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  return (
    <label className={TOUCH_BOX_CLASS}>
      <Checkbox
        className="size-(--icon-size-sm)"
        checked={allSelected}
        indeterminate={someSelected && !allSelected}
        disabled={disabled}
        onChange={onToggle}
      />
      <span className="sr-only">{t("table.select_all")}</span>
    </label>
  );
}

const BUSY_COPY: Record<RowAction, MessageKey> = {
  rename: "home.renaming",
  duplicate: "home.duplicating",
  stop: "home.stopping",
  retry: "home.retrying",
  delete: "home.deleting",
};
const FAILED_COPY: Record<RowAction, MessageKey> = {
  rename: "home.rename_error",
  duplicate: "home.duplicate_error",
  stop: "home.stop_error",
  retry: "home.retry_error",
  delete: "home.delete_error",
};

function LoraTableHead({
  sortBy,
  sortOrder,
  onSort,
  selectAll,
}: {
  sortBy: WorkflowSortField;
  sortOrder: "asc" | "desc";
  onSort: (field: WorkflowSortField) => void;
  /** The select-all box, once there are rows to select. */
  selectAll?: React.ReactNode;
}) {
  const sortable = (field: WorkflowSortField, label: string, className?: string, align?: "start" | "end") => (
    <SortableHeaderCell
      active={sortBy === field}
      direction={sortBy === field ? sortOrder : "asc"}
      onSort={() => onSort(field)}
      className={className}
      align={align}
    >
      {label}
    </SortableHeaderCell>
  );
  return (
    <thead className="max-sm:hidden">
      <tr>
        <TableHeaderCell className="relative w-[calc(var(--icon-size-sm)+2*var(--box-padding))]">{selectAll}</TableHeaderCell>
        <TableHeaderCell className="w-(--table-col-xs)">
          <span className="sr-only">{t("home.col_name")}</span>
        </TableHeaderCell>
        {sortable("name", t("home.col_name"))}
        {sortable("type", t("home.col_type"), "w-(--table-col-sm)")}
        <TableHeaderCell className="w-(--table-col-sm) max-lg:hidden">{t("home.col_model")}</TableHeaderCell>
        <TableHeaderCell className="md:w-(--table-col-md) lg:w-(--table-col-lg)">{t("home.col_activity")}</TableHeaderCell>
        {sortable("updated_at", t("home.col_updated"), "w-(--table-col-md) lg:w-(--table-col-lg)", "end")}
        <TableHeaderCell className="w-(--table-col-xs)">
          <span className="sr-only">{t("home.col_actions")}</span>
        </TableHeaderCell>
      </tr>
    </thead>
  );
}

/**
 * Rename in place (US5 scenario 5): Enter or leaving the field saves; Escape keeps the name.
 * Enter and Escape hand focus back to the row; leaving with Tab keeps wherever Tab went.
 */
function RenameField({
  name,
  onDone,
  onCancel,
}: {
  name: string;
  onDone: (name: string, refocus: boolean) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(name);
  const ref = useRef<HTMLInputElement>(null);
  const cancelled = useRef(false);
  const committed = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  return (
    <Input
      ref={ref}
      size="sm"
      // The name's own size and weight, with its first letter where the link's was, so
      // the field reads as the same name being edited.
      className="-ml-[calc(var(--control-padding-x-sm)+var(--border-1))] w-[calc(100%+var(--control-padding-x-sm)+var(--border-1))] text-200 font-medium"
      aria-label={t("home.rename_label", { name })}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          committed.current = true;
          onDone(draft, true);
        }
        if (event.key === "Escape") {
          cancelled.current = true;
          onCancel();
        }
      }}
      onBlur={() => {
        if (!cancelled.current && !committed.current) onDone(draft, false);
      }}
    />
  );
}

/**
 * Home with no LoRAs yet: the Motion Stack mark as empty outlines, the thing the user is
 * about to build. Its pieces settle in once, bottom first, and pointing at New LoRA sets
 * the first piece. Reduced motion zeroes the timing, so the pieces appear at once.
 */
function FirstRunState() {
  const [pointing, setPointing] = useState(false);
  const [entered, setEntered] = useState(false);
  const point = () => setPointing(true);
  const leave = () => setPointing(false);
  return (
    <EmptyState
      art={
        <span
          className={cn(
            // Twice the 28 px icon it replaces.
            "flex text-500 text-foreground [&_rect]:transition-[fill] [&_rect]:duration-(--duration-fast)",
            // Dashed, so the outlines read as places still to fill.
            "[&_rect:not([data-set])]:[stroke-dasharray:4_3]",
            !entered &&
              cn(
                "[&_rect:not([data-set])]:animate-piece-in [&_rect]:[transform-box:fill-box]",
                "[&_rect:nth-child(2)]:[animation-delay:var(--stagger-step)]",
                "[&_rect:nth-child(3)]:[animation-delay:calc(2*var(--stagger-step))]",
                "[&_rect:nth-child(4)]:[animation-delay:calc(3*var(--stagger-step))]",
              ),
          )}
          onAnimationEnd={(event) => {
            if (event.target === event.currentTarget.querySelector("rect:last-child")) setEntered(true);
          }}
        >
          <StackMark set={pointing ? 1 : 0} className="size-[2em]" />
        </span>
      }
      title={t("home.empty_title")}
      action={
        <Button asChild variant="primary">
          <Link href={routes.newLora()} onPointerEnter={point} onPointerLeave={leave} onFocus={point} onBlur={leave}>
            {t("home.new")}
          </Link>
        </Button>
      }
    />
  );
}

/**
 * `active`, but only once it has stayed true for `delayMs`, and false the moment it ends,
 * so a fast answer never makes the list blink (apps/lora-studio/web/CLAUDE.md "Avoid indicator
 * flicker").
 */
function useDelayedFlag(active: boolean, delayMs: number): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => setShown(true), delayMs);
    return () => {
      clearTimeout(timer);
      setShown(false);
    };
  }, [active, delayMs]);
  return shown;
}

/**
 * The row's name, which carries across into the studio header when the LoRA opens. It is
 * named for the view transition only while one runs to its own LoRA, because a name may
 * be on only one element of the page.
 */
function LoraNameLink({ href, name }: { href: string; name: string }) {
  const opening = useTransitioningTo(href);
  return (
    <Link
      href={href}
      viewTransition
      className={cn("font-medium text-foreground hover:underline", opening && "[view-transition-name:lora-name]")}
    >
      {name}
    </Link>
  );
}
