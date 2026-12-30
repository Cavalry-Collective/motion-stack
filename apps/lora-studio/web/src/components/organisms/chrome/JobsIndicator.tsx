import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { CircleStop, RotateCcw, X } from "lucide-react";

import { Badge } from "@/components/atoms/Badge";
import { Button } from "@/components/atoms/Button";
import { StatusDot } from "@/components/atoms/StatusDot";
import { useConfirm } from "@/components/molecules/ConfirmDialog";
import { MenuControl, MenuItem, MenuPop } from "@/components/molecules/MenuPop";
import { runningProgress } from "@/components/organisms/home/activity-model";
import { formatWait } from "@/components/organisms/studio/GenerationPhase";
import { stageLabel } from "@/components/organisms/studio/StageRail";
import { stageForStep } from "@/components/organisms/studio/stage-model";
import { workerActivity } from "@/components/organisms/studio/worker-activity";
import { WORKER_STEP_LABELS } from "@/components/organisms/studio/WorkerActivityLine";
import { t } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { cn } from "@/lib/cn";
import { workerFailureMessage } from "@/lib/error-message";
import { useNow } from "@/lib/use-now";
import { providerLabel } from "@/lib/workflow-labels";
import { useRouter } from "@/lib/navigation";
import { routes, segmentForWorkflowStep } from "@/lib/routes";
import { dismissJob, rerunJob, terminateJob } from "@/services/jobs";
import type { JobInFlight } from "@/services/jobs";
import { useJobsInFlight } from "@/store/jobs";

/**
 * The topbar's "N jobs running" light (design/workflows.html). Polling, not
 * websockets.
 *
 * One row per *job*, not per workflow: a workflow can have several in flight, and
 * stopping the one that is stuck should not kill the rest (review round 19). Each row
 * opens the workflow it belongs to, or terminates just that job; Terminate all at the
 * foot stops every one of them.
 *
 * A failure stays listed until it is re-run or dismissed (vstack review comment cmxawkv).
 * This is the only screen that sees jobs from every workflow, so a failure on a workflow
 * nobody has open is otherwise never reported at all. Failures come first, since they
 * are why the light turned red and the user opened the menu.
 *
 * Every control in the menu is a menu item, so the arrow keys reach the row actions and
 * the footer as well as the rows.
 */
export function JobsIndicator() {
  const router = useRouter();
  const { confirm, notice } = useConfirm();
  const [terminatingId, setTerminatingId] = useState<string | null>(null);
  const triggerId = useId();
  const now = useNow(CLOCK_MS);

  // Shared with Home's Activity column (store/jobs.tsx). A failed poll stays silent here:
  // the last counts keep rendering.
  const { status, jobs: data, reload } = useJobsInFlight();

  /**
   * A dialog opened from inside the menu leaves nothing to hand focus back to once it
   * closes, so focus would fall to the top of the page. It goes back to the jobs button.
   * Deferred, so it lands after the dialog's own focus return.
   */
  function refocusTrigger() {
    setTimeout(() => document.getElementById(triggerId)?.focus(), 0);
  }

  /** `busy` blocks the whole menu, so two actions can't race the same reload. */
  async function run(busy: string, action: () => Promise<unknown>, errorKey: MessageKey) {
    if (terminatingId) return;
    setTerminatingId(busy);
    try {
      await action();
      reload();
    } catch {
      // Keep the menu usable; the next poll refreshes counts either way.
      await notice({ title: t(errorKey) });
      refocusTrigger();
    } finally {
      setTerminatingId(null);
    }
  }

  /**
   * Terminate closes the menu as it is chosen, and asks on the next tick, so the confirm
   * dims the page on its own rather than opening over a menu that is still there.
   */
  function confirmAfterMenuCloses(title: string, confirmLabel: string, action: () => Promise<void>) {
    setTimeout(async () => {
      const confirmed = await confirm({ title, confirmLabel });
      refocusTrigger();
      if (confirmed) await action();
    }, 0);
  }

  function handleTerminateOne(job: JobInFlight) {
    confirmAfterMenuCloses(
      t("chrome.terminate_job_confirm", { name: job.workflowName }),
      t("chrome.terminate_job"),
      () => run(busyKey("terminate", job.id), () => terminateJob(job.id), "chrome.terminate_error"),
    );
  }

  /** Starts the work again. The backend dispatches by kind and takes the failure off the list. */
  async function handleRerun(job: JobInFlight) {
    await run(busyKey("rerun", job.id), () => rerunJob(job.id), "chrome.rerun_job_error");
  }

  /** Acknowledges a failure. Only the listing goes; the workflow keeps its history. */
  async function handleDismiss(job: JobInFlight) {
    await run(busyKey("dismiss", job.id), () => dismissJob(job.id), "chrome.dismiss_job_error");
  }

  /** Acknowledges every failure at once; each LoRA keeps its history, as with one. */
  async function handleDismissAll(failed: JobInFlight[]) {
    await run(DISMISS_ALL, async () => {
      const results = await Promise.allSettled(failed.map((job) => dismissJob(job.id)));
      if (results.every((result) => result.status === "rejected")) {
        throw results[0].reason;
      }
    }, "chrome.dismiss_job_error");
  }

  function handleTerminateAll(jobs: JobInFlight[]) {
    confirmAfterMenuCloses(
      t("chrome.terminate_all_confirm", { count: jobs.length }),
      t("chrome.terminate_all", { count: jobs.length }),
      () => terminateAll(jobs),
    );
  }

  async function terminateAll(jobs: JobInFlight[]) {
    // One call per job rather than one per workflow: the list is what the user is
    // looking at, so it is what gets stopped. `allSettled`, not `all`: with 19+ calls
    // firing at once, one request hitting a transient failure must not make the whole
    // batch read as failed when the other 18 actually went through — reload() still
    // runs after, so whatever did succeed shows up either way.
    await run(TERMINATE_ALL, async () => {
      const results = await Promise.allSettled(jobs.map((job) => terminateJob(job.id)));
      if (results.every((result) => result.status === "rejected")) {
        throw results[0].reason;
      }
    }, "chrome.terminate_error");
  }

  // Nothing to say until the first answer, or while the backend is unreachable.
  if (status !== "ready" && data.length === 0) return null;

  const jobs = data;
  const active = jobs.filter((job) => !hasFailed(job));
  const failed = jobs.filter(hasFailed);
  const message = triggerMessage(jobs);
  /** Lets a row's action keep the menu open while it runs, so its busy state is seen. */
  const stayOpen = (action: () => void) => (event: Event) => {
    event.preventDefault();
    action();
  };

  return (
    <MenuPop
      // Wider than the default menu: a row carries a workflow name, a step and a
      // right-aligned status, and at 11rem the middle line wrapped on every row. Capped
      // too, or one long LoRA name stretched the menu across half the screen.
      className={cn(
        "min-w-[min(calc(var(--spacing-6)*5.5),calc(100vw-2*var(--gutter-screen)))]",
        "max-w-[min(var(--drawer-width),calc(100vw-2*var(--gutter-screen)))]",
      )}
      trigger={
        // Shrinks on a narrow phone so the top bar keeps to one line; the dot stays.
        <Button id={triggerId} variant="ghost" size="sm" className="min-w-[0px] gap-1 text-200">
          {jobs.length > 0 ? (
            <StatusDot intent={jobs.some(hasFailed) ? "bad" : "ok"} />
          ) : null}
          <span aria-live="polite" className="truncate">{message}</span>
        </Button>
      }
    >
      <ReloadOnOpen reload={reload} />
      {jobs.length === 0 ? (
        <MenuItem disabled>{t("chrome.no_jobs_running")}</MenuItem>
      ) : (
        <>
          {/* An expand can put 35 jobs in here, which ran off the bottom of the screen and
              took "Terminate all" with it. The list scrolls inside the popover; the
              footer action below stays put. */}
          <JobList>
          {[...failed, ...active].map((job) => {
            const { pct, minutesLeft } = runningProgress(job, now);
            const stage = stageLabel(stageForStep(job.currentStep));
            return (
            <div
              key={job.id}
              className="flex items-center gap-1 rounded-1 p-1 data-highlighted:bg-transparent"
            >
              {/* A MenuItem, so selecting a row closes the menu as it navigates — as a
                  plain button the popover stayed open and the click looked ignored. */}
              <MenuItem
                asChild
                onSelect={() =>
                  router.push(routes.wizardStep(job.workflowId, segmentForWorkflowStep(job.currentStep)))
                }
              >
                <button
                  type="button"
                  className={cn(
                    "min-w-0 flex-1 cursor-pointer rounded-1 border-0 bg-transparent p-2 text-left",
                    "text-200 leading-tight text-foreground hover:bg-muted",
                  )}
                >
                  {/* What the job *is* reads down the left; what it is *doing* sits at the
                      right edge, so a column of statuses can be scanned without reading
                      each row's name and step first. */}
                  <span className="flex items-center gap-3">
                    <span className="grid min-w-0 flex-1 gap-1">
                      <span className="font-medium [overflow-wrap:anywhere]">{job.workflowName}</span>
                      <span className="flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
                        {/* The studio's stage name, the screen the row lands on when clicked,
                            then how far the job has got once that is known. */}
                        {pct === null
                          ? t("chrome.job_line", { step: stage, type: t(jobLineKey(job, now)) })
                          : minutesLeft === null
                            ? t("chrome.job_progress", { stage, pct })
                            : t("chrome.job_progress_left", { stage, pct, minutes: minutesLeft })}
                        {job.provider ? <Badge>{providerLabel(job.provider)}</Badge> : null}
                      </span>
                      {hasFailed(job) && job.error ? (
                        <span className="text-caption text-destructive [overflow-wrap:anywhere]">
                          {workerFailureMessage(job.error, "job")}
                        </span>
                      ) : null}
                      {/* Stuck needs the user to act, so it is red and says what to do;
                          waiting only needs patience, so it stays grey. */}
                      {job.queueState === "recovery_needed" ? (
                        <span className="text-caption text-destructive">
                          {t("chrome.job_stuck", { elapsed: formatWait(job.queueAgeMs ?? 0) })}
                        </span>
                      ) : job.queueState === "delayed" ? (
                        <span className="text-caption text-muted-foreground tabular-nums">
                          {t("activity.waiting", { wait: formatWait(job.queueAgeMs ?? 0) })}
                        </span>
                      ) : null}
                    </span>
                    <span className="shrink-0 text-caption text-muted-foreground tabular-nums">
                      {pct === null ? t(jobStatusKey(job.status)) : `${pct}%`}
                    </span>
                  </span>
                </button>
              </MenuItem>
              {/* Quiet, like every other row-level control in a menu — the confirm is
                  what guards the job, not a red button sitting beside every row.
                  Worker recovery is not here: cycling restarts a whole endpoint, so it
                  lives on the endpoint row in Settings → Connections.

                  A failure has nothing left to stop, so the same slot carries what can
                  still be done with it: start it again, or say it has been seen. Stopping
                  paid work has its own glyph, so it never looks like hiding a row.

                  Every row keeps room for two actions, so the status words line up in one
                  column however many actions a row has. */}
              <span className="flex w-[calc(2*var(--control-height)+var(--spacing-1))] shrink-0 justify-end gap-1 pointer-coarse:w-[calc(2*var(--touch-target-min)+var(--spacing-1))]">
              {hasFailed(job) ? (
                <>
                  {job.rerunnable ? (
                    <MenuControl onSelect={stayOpen(() => void handleRerun(job))}>
                      <Button
                        variant="ghost"
                        size="sm"
                        className={ROW_ACTION_CLASS}
                        aria-label={t("chrome.rerun_job")}
                        busy={terminatingId === busyKey("rerun", job.id)}
                      >
                        <RotateCcw aria-hidden size={16} />
                      </Button>
                    </MenuControl>
                  ) : null}
                  <MenuControl onSelect={stayOpen(() => void handleDismiss(job))}>
                    <Button
                      variant="ghost"
                      size="sm"
                      className={ROW_ACTION_CLASS}
                      aria-label={t("chrome.dismiss_job")}
                      busy={terminatingId === busyKey("dismiss", job.id)}
                    >
                      <X aria-hidden size={16} />
                    </Button>
                  </MenuControl>
                </>
              ) : (
                <MenuControl onSelect={() => handleTerminateOne(job)}>
                  <Button
                    variant="ghost"
                    size="sm"
                    className={ROW_ACTION_CLASS}
                    aria-label={t("chrome.terminate_job")}
                    busy={terminatingId === busyKey("terminate", job.id)}
                  >
                    <CircleStop aria-hidden size={16} />
                  </Button>
                </MenuControl>
              )}
              </span>
            </div>
            );
          })}
          </JobList>

          {/* Counted over the live jobs alone: a failure has nothing left to stop, and
              offering to terminate one would promise something that cannot happen.
              Failures pile up across LoRAs nobody has open, so they clear in one go too. */}
          {active.length > 1 || failed.length > 1 ? (
            <div className="mt-1 grid gap-1 border-t border-border p-1 pt-2">
              {failed.length > 1 ? (
                <MenuControl onSelect={stayOpen(() => void handleDismissAll(failed))}>
                  <Button size="sm" block busy={terminatingId === DISMISS_ALL}>
                    {terminatingId === DISMISS_ALL
                      ? t("chrome.dismissing")
                      : t("chrome.dismiss_all", { count: failed.length })}
                  </Button>
                </MenuControl>
              ) : null}
              {active.length > 1 ? (
                <MenuControl onSelect={() => handleTerminateAll(active)}>
                  <Button variant="danger" size="sm" block busy={terminatingId === TERMINATE_ALL}>
                    {terminatingId === TERMINATE_ALL
                      ? t("chrome.terminating")
                      : t("chrome.terminate_all", { count: active.length })}
                  </Button>
                </MenuControl>
              ) : null}
            </div>
          ) : null}

        </>
      )}
    </MenuPop>
  );
}

export function hasFailed(job: JobInFlight) {
  return job.status === "failed";
}

/**
 * Worst state wins, as on the endpoints light beside it: a failure nobody has dealt with
 * is what the operator needs to know, and a count of healthy jobs cannot report it.
 * Below that, "running" would be a lie while every job is still waiting on a worker — a
 * queued job that never dispatches (apps/lora-studio/workers/README.md "Resumed workers are poison")
 * looks healthy behind it. The per-row status carries the breakdown either way.
 */
function triggerMessage(jobs: JobInFlight[]) {
  if (jobs.length === 0) return t("chrome.no_jobs_running");

  const failed = jobs.filter(hasFailed);
  if (failed.length > 0) {
    return failed.length === 1
      ? t("chrome.jobs_failed_one", { count: failed.length })
      : t("chrome.jobs_failed_other", { count: failed.length });
  }

  if (jobs.every((job) => job.status === "queued")) {
    return jobs.length === 1
      ? t("chrome.jobs_queued_one", { count: jobs.length })
      : t("chrome.jobs_queued_other", { count: jobs.length });
  }
  return jobs.length === 1
    ? t("chrome.jobs_running_one", { count: jobs.length })
    : t("chrome.jobs_running_other", { count: jobs.length });
}

/**
 * The scrolling list of job rows. It grows with the screen, so a phone or a laptop shows
 * every job it has room for. While rows remain below, its bottom edge fades, so a row cut
 * at the edge reads as continuing rather than as the last one.
 */
function JobList({ children }: { children: ReactNode }) {
  const listRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const measure = () => {
      const hasMore = list.scrollTop + list.clientHeight < list.scrollHeight - 1;
      list.toggleAttribute("data-more", hasMore);
    };
    measure();
    list.addEventListener("scroll", measure, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(list);
    for (const row of Array.from(list.children)) observer?.observe(row);
    return () => {
      list.removeEventListener("scroll", measure);
      observer?.disconnect();
    };
  }, [children]);

  return (
    <div
      ref={listRef}
      className={cn(
        "max-h-[min(24rem,calc(100dvh-12rem))] overflow-y-auto",
        "data-more:[mask-image:linear-gradient(to_bottom,#000_calc(100%-2rem),transparent)]",
      )}
    >
      {children}
    </div>
  );
}

/**
 * Asks for a fresh list as the menu opens; the menu's content mounts only while it is
 * open. Between polls the list can be 15 s old, and a job started a moment ago missing
 * from it read as a job that never started.
 */
function ReloadOnOpen({ reload }: { reload: () => void }) {
  useEffect(() => {
    reload();
  }, [reload]);
  return null;
}

/** Sentinels for the busy flag — no job carries these ids. */
const TERMINATE_ALL = "all";
const DISMISS_ALL = "dismiss-all";

/** One job can offer two actions, so the busy flag names the action as well as the job. */
function busyKey(action: "terminate" | "rerun" | "dismiss", jobId: string) {
  return `${action}:${jobId}`;
}

const ROW_ACTION_CLASS = "min-h-(--control-height) min-w-(--control-height) shrink-0 px-0";

/** How often the time left recounts between job polls, as on Home. */
const CLOCK_MS = 30_000;


/**
 * The second line's words when there is no percent to show: the step a running job is on
 * before or after its own work, as the Train screen names it, or else what kind of job it is.
 */
function jobLineKey(job: JobInFlight, now: number): MessageKey {
  const activity = workerActivity(job, now);
  if (job.status === "running" && activity && activity.kind !== "waiting" && activity.kind !== "working") {
    return WORKER_STEP_LABELS[activity.kind];
  }
  return jobTypeKey(job.type);
}

function jobTypeKey(type: string) {
  switch (type) {
    case "dataset_batch":
      return "chrome.job_type_dataset_batch" as const;
    case "dataset_item":
      return "chrome.job_type_dataset_item" as const;
    case "train":
      return "chrome.job_type_train" as const;
    case "preview":
      return "chrome.job_type_preview" as const;
    case "reference_edit":
      return "chrome.job_type_reference_edit" as const;
    default:
      return "chrome.job_type_other" as const;
  }
}

function jobStatusKey(status: string) {
  if (status === "queued") return "chrome.job_queued" as const;
  if (status === "failed") return "chrome.job_failed" as const;
  return "chrome.job_running" as const;
}
