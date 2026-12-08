import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { ErrorText } from "@/components/atoms/ErrorText";
import { Skeleton } from "@/components/atoms/Skeleton";
import { StatusDot } from "@/components/atoms/StatusDot";
import { ActionError } from "@/components/molecules/ActionError";
import { Banner } from "@/components/molecules/Banner";
import { useConfirm } from "@/components/molecules/ConfirmDialog";
import { DataTable, TableBody, TableCell, TableHeaderCell } from "@/components/molecules/DataTable";
import { SectionHead } from "@/components/molecules/SectionHead";
import { useToast } from "@/components/molecules/Toast";
import { t, tCount } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { cn } from "@/lib/cn";
import { errorCorrelationId, errorMessage } from "@/lib/error-message";
import { Link } from "@/lib/navigation";
import { routes } from "@/lib/routes";
import { useResource } from "@/lib/use-resource";
import {
  WORKERS_MAX_LIMIT,
  listWorkers,
  purgeQueue,
  resetEndpointWorkers,
  setWorkersMax,
  terminateWorker,
} from "@/services/runpod";
import type { Worker, WorkerPool } from "@/services/runpod";
import { ENDPOINT_NAMES } from "@/services/settings";
import type { EndpointName } from "@/services/settings";

import { WORKER_STATUS_DOT, WORKER_STATUS_KEY, formatUptime, steppedMax } from "./workers-model";
import type { PoolView } from "./workers-model";

const POLL_MS = 10_000;
const COLUMN_COUNT = 6;

/** A worker cell inside its stacked phone block: the row carries the padding and divider. */
const STACKED_CELL = "max-md:border-b-0 max-md:p-[0px]";

const POOL_LABEL_KEY: Record<EndpointName, MessageKey> = {
  qwen_edit: "workers.pool_qwen_edit",
  lora_train: "workers.pool_lora_train",
  preview: "workers.pool_preview",
};

const JOB_TYPE_KEY: Record<string, MessageKey> = {
  dataset_item: "chrome.job_type_dataset_item",
  dataset_batch: "chrome.job_type_dataset_item",
  train: "chrome.job_type_train",
  preview: "chrome.job_type_preview",
};

/**
 * Settings → Workers (specs/010-redesign FR-028, design/studio-redesign.html → Settings →
 * Workers): every GPU worker per pool, with the pool's maximum, queue and the actions an
 * operator needs when a pool is wedged. Polls while the section is open.
 */
export function WorkersSection() {
  // Pools whose last read failed, so a RunPod outage is said once rather than per pool.
  const [failedPools, setFailedPools] = useState<ReadonlySet<EndpointName>>(new Set());
  const [retryCount, setRetryCount] = useState(0);
  const allDown = failedPools.size === ENDPOINT_NAMES.length;
  const reportFailed = useCallback((kind: EndpointName, failed: boolean) => {
    setFailedPools((current) => {
      if (current.has(kind) === failed) return current;
      const next = new Set(current);
      if (failed) next.add(kind);
      else next.delete(kind);
      return next;
    });
  }, []);

  return (
    <Card className="grid gap-4">
      <SectionHead as="h2" title={t("workers.title")} />
      {allDown ? (
        <Banner role="alert" intent="bad" className="items-center">
          <div className="grid gap-1">
            <p className="m-0 text-200 font-medium">{t("workers.all_down_title")}</p>
            <p className="m-0 text-caption text-muted-foreground">{t("workers.all_down_caption")}</p>
          </div>
          <Button size="sm" className="ml-auto flex-none" onClick={() => setRetryCount((count) => count + 1)}>
            {t("error.retry")}
          </Button>
        </Banner>
      ) : null}
      {/* Below md each worker stacks into a short block, so no action sits past the edge. */}
      <DataTable className="max-md:block max-md:[&_tbody]:block max-md:[&_tr]:grid">
        <thead className="max-md:hidden">
          <tr>
            <TableHeaderCell>{t("workers.col_worker")}</TableHeaderCell>
            <TableHeaderCell className="max-md:hidden">{t("workers.col_gpu")}</TableHeaderCell>
            <TableHeaderCell>{t("workers.col_state")}</TableHeaderCell>
            <TableHeaderCell>{t("workers.col_job")}</TableHeaderCell>
            <TableHeaderCell className="text-right max-md:hidden">{t("workers.col_up")}</TableHeaderCell>
            <TableHeaderCell>
              <span className="sr-only">{t("workers.col_actions")}</span>
            </TableHeaderCell>
          </tr>
        </thead>
        <TableBody>
          {ENDPOINT_NAMES.map((kind) => (
            <PoolLoader key={kind} kind={kind} retryCount={retryCount} quietError={allDown} onFailedChange={reportFailed} />
          ))}
        </TableBody>
      </DataTable>
    </Card>
  );
}

/**
 * One pool, read on its own: a slow RunPod answer for one pool never holds back the
 * others, and a pool still waiting says so in its own rows.
 */
function PoolLoader({
  kind,
  retryCount,
  quietError,
  onFailedChange,
}: {
  kind: EndpointName;
  /** Bumped by the outage notice's Try again, which re-asks every pool. */
  retryCount: number;
  /** Every pool failed and the notice above the table says why, so the row only says "Not available". */
  quietError: boolean;
  onFailedChange: (kind: EndpointName, failed: boolean) => void;
}) {
  const load = useCallback((signal: AbortSignal) => listWorkers(kind, { signal }), [kind]);
  const { status, data, error, reload } = useResource(load, { pollMs: POLL_MS, pollOnError: true });
  const failed = status === "error";

  useEffect(() => onFailedChange(kind, failed), [kind, failed, onFailedChange]);
  useEffect(() => {
    if (retryCount > 0) reload();
  }, [retryCount, reload]);

  return (
    <PoolRows
      view={{ kind, pool: failed ? null : data, error: failed ? error : null }}
      loading={status === "loading"}
      quietError={quietError}
      onChanged={reload}
    />
  );
}

type Busy = "max" | "purge" | "terminate-all" | `worker:${string}` | null;

function PoolRows({
  view,
  loading,
  quietError,
  onChanged,
}: {
  view: PoolView;
  loading: boolean;
  quietError: boolean;
  onChanged: () => void;
}) {
  const { kind, pool, error } = view;
  const { confirm } = useConfirm();
  const showToast = useToast();
  const [busy, setBusy] = useState<Busy>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  // The action that failed, so "Try again" re-runs it as it was.
  const [retry, setRetry] = useState<(() => void) | null>(null);
  // Shown at once, before the PATCH answers; the next poll confirms it.
  const [pendingMax, setPendingMax] = useState<number | null>(null);
  // Terminate all ran out of time with workers still up. A toast would fade before the
  // operator read that the pool needs another press, so this stays under the pool.
  const [drainPending, setDrainPending] = useState(false);
  const poolLabel = t(POOL_LABEL_KEY[kind]);
  const poolEmpty = pool !== null && pool.workers.length === 0;

  // The first read that finds the pool empty settles it, so the notice goes with it.
  if (drainPending && poolEmpty) setDrainPending(false);

  async function act(nextBusy: Busy, action: () => Promise<unknown>, done?: string) {
    setBusy(nextBusy);
    setActionError(null);
    setRetry(null);
    try {
      await action();
      if (done) showToast(done);
      onChanged();
    } catch (cause) {
      setActionError(cause);
      setRetry(() => () => void act(nextBusy, action, done));
    } finally {
      setBusy(null);
    }
  }

  function changeMax(current: number, delta: -1 | 1) {
    const next = steppedMax(current, delta);
    setPendingMax(next);
    void act("max", () => setWorkersMax(kind, next)).finally(() => setPendingMax(null));
  }

  async function purge(current: WorkerPool) {
    const waiting = current.queue?.inQueue ?? 0;
    if (waiting > 0 && !(await confirm({ title: t("workers.purge_confirm", { count: waiting, pool: poolLabel }) }))) return;
    await act("purge", async () => {
      const { removed } = await purgeQueue(kind);
      showToast(t("workers.purged", { count: removed, pool: poolLabel }));
    });
  }

  async function terminateAll() {
    if (!(await confirm({ title: t("workers.terminate_all_confirm", { pool: poolLabel }) }))) return;
    await act("terminate-all", async () => {
      // One bounded drain per click (cycle-endpoint-workers.js); when the pool has not
      // emptied in time the operator is told, and clicking again drains again.
      const { drainConfirmed } = await resetEndpointWorkers(kind);
      setDrainPending(!drainConfirmed);
      if (drainConfirmed) showToast(t("workers.terminated_all", { pool: poolLabel }));
    });
  }

  async function terminateOne(worker: Worker) {
    if (!(await confirm({ title: t("workers.terminate_confirm", { id: worker.id }) }))) return;
    await act(`worker:${worker.id}`, () => terminateWorker(kind, worker.id), t("workers.terminated", { id: worker.id }));
  }

  const workersMax = pendingMax ?? pool?.workersMax ?? 0;

  return (
    <>
      <tr className="bg-muted">
        <TableCell colSpan={COLUMN_COUNT}>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <span className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-medium">{poolLabel}</span>
              {pool ? (
                <span className="text-caption text-muted-foreground tabular-nums">
                  {tCount("workers.pool_summary", pool.workers.length, {
                    queue: pool.queue ? pool.queue.inQueue : "—",
                  })}
                </span>
              ) : null}
              {pool?.workersMax === 0 ? (
                <span className="text-caption text-destructive">{t("workers.switched_off")}</span>
              ) : null}
            </span>
            {pool ? (
              <span className="flex flex-wrap items-center gap-2">
                <span className="flex items-center gap-1 text-caption text-muted-foreground" role="group" aria-label={t("workers.max_label", { pool: poolLabel })}>
                  {t("workers.max")}
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={t("workers.max_fewer")}
                    disabled={busy !== null || workersMax <= 0}
                    onClick={() => changeMax(workersMax, -1)}
                  >
                    −
                  </Button>
                  <span className="min-w-(--spacing-4) text-center text-foreground tabular-nums" aria-live="polite">
                    {workersMax}
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={t("workers.max_more")}
                    disabled={busy !== null || workersMax >= WORKERS_MAX_LIMIT}
                    onClick={() => changeMax(workersMax, 1)}
                  >
                    +
                  </Button>
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  busy={busy === "purge"}
                  disabled={busy !== null && busy !== "purge"}
                  onClick={() => void purge(pool)}
                >
                  {busy === "purge" ? t("workers.purging") : t("workers.purge")}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  busy={busy === "terminate-all"}
                  disabled={(busy !== null && busy !== "terminate-all") || pool.workers.length === 0 || pool.workersMax === 0}
                  onClick={() => void terminateAll()}
                >
                  {busy === "terminate-all" ? t("workers.terminating") : t("workers.terminate_all")}
                </Button>
              </span>
            ) : null}
          </div>
          {/* RunPod failures read one way through errorMessage; an action's failure sits
              under the pool's controls with Try again. */}
          {error && quietError ? (
            <p className="m-0 mt-1 text-caption text-muted-foreground">{t("workers.not_available")}</p>
          ) : error ? (
            <ErrorText className="mt-1">
              {errorMessage(error, "workers.load_error")}
              {errorCorrelationId(error) ? (
                <span className="ml-2 font-mono">{t("error.reference", { id: errorCorrelationId(error) ?? "" })}</span>
              ) : null}
            </ErrorText>
          ) : null}
          {actionError ? (
            <ActionError
              className="mt-1"
              error={actionError}
              fallbackKey="workers.action_error"
              onRetry={retry ?? undefined}
              align="end"
            />
          ) : null}
          {drainPending ? (
            <Banner intent="warn" className="mt-2 items-center px-3 py-2 text-caption">
              <p className="m-0">{t("workers.terminate_unconfirmed", { pool: poolLabel })}</p>
              <Button
                size="sm"
                className="ml-auto flex-none"
                busy={busy === "terminate-all"}
                disabled={busy !== null && busy !== "terminate-all"}
                onClick={() => void terminateAll()}
              >
                {t("workers.terminate_all_again")}
              </Button>
            </Banner>
          ) : null}
        </TableCell>
      </tr>
      {loading ? (
        <tr>
          <TableCell colSpan={COLUMN_COUNT}>
            <span role="status" className="flex items-center gap-3 text-caption text-muted-foreground">
              <Skeleton className="h-3 w-(--table-col-lg) max-w-full" />
              {t("workers.still_loading")}
            </span>
          </TableCell>
        </tr>
      ) : null}
      {pool && pool.workers.length === 0 ? (
        <tr>
          <TableCell colSpan={COLUMN_COUNT} className="text-caption text-muted-foreground">
            {t("workers.none")}
          </TableCell>
        </tr>
      ) : null}
      {pool?.workers.map((worker) => (
          <tr
            key={worker.id}
            className="max-md:grid-cols-[minmax(0,1fr)_auto] max-md:items-center max-md:gap-x-3 max-md:gap-y-1 max-md:border-b max-md:border-border max-md:px-(--box-padding) max-md:py-(--box-padding-sm) max-md:last:border-b-0"
          >
            <TableCell className={cn(STACKED_CELL, "font-mono text-caption whitespace-nowrap max-md:col-start-1 max-md:row-start-1")}>
              {worker.id}
            </TableCell>
            <TableCell className={cn(STACKED_CELL, "text-caption text-muted-foreground max-md:col-[1/-1] max-md:row-start-2")}>
              {worker.gpu || worker.dataCenter ? (
                <>
                  {worker.gpu}
                  {/* The long GPU name may wrap; the datacenter never splits at its hyphens. */}
                  {worker.dataCenter ? (
                    <span className="whitespace-nowrap">
                      {worker.gpu ? " · " : ""}
                      {worker.dataCenter}
                    </span>
                  ) : null}
                </>
              ) : (
                "—"
              )}
            </TableCell>
            <TableCell className={cn(STACKED_CELL, "max-md:col-start-2 max-md:row-start-1 max-md:justify-self-end")}>
              <span className="flex items-center gap-2 whitespace-nowrap">
                <StatusDot intent={WORKER_STATUS_DOT[worker.status]} />
                {t(WORKER_STATUS_KEY[worker.status])}
              </span>
            </TableCell>
            {/* With the JOB heading hidden on a phone, a lone dash would read as a glitch, so
                an idle worker's block leaves the line out there. */}
            <TableCell
              className={cn(STACKED_CELL, "text-caption max-md:col-start-1 max-md:row-start-3", !worker.job && "max-md:hidden")}
            >
              {worker.job ? (
                <>
                  <Link href={routes.wizard(worker.job.workflowId)}>{worker.job.workflowName}</Link>
                  <span className="text-muted-foreground">
                    {" · "}
                    {t(JOB_TYPE_KEY[worker.job.type] ?? "chrome.job_type_other")}
                  </span>
                </>
              ) : (
                <span className="text-muted-foreground">—</span>
              )}
            </TableCell>
            <TableCell className="text-right text-caption whitespace-nowrap text-muted-foreground tabular-nums max-md:hidden">
              {formatUptime(worker.uptimeSeconds) ?? "—"}
            </TableCell>
            <TableCell className={cn(STACKED_CELL, "text-right max-md:col-start-2 max-md:row-start-3")}>
              {pool.canTerminateWorker ? (
                <Button
                  size="sm"
                  busy={busy === `worker:${worker.id}`}
                  disabled={busy !== null && busy !== `worker:${worker.id}`}
                  onClick={() => void terminateOne(worker)}
                >
                  {busy === `worker:${worker.id}` ? t("workers.terminating") : t("workers.terminate")}
                </Button>
              ) : null}
            </TableCell>
          </tr>
      ))}
    </>
  );
}
