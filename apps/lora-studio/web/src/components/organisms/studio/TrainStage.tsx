import { useEffect, useRef, useState } from "react";

import { ExternalLink } from "lucide-react";

import { Badge } from "@/components/atoms/Badge";
import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { ProgressBar } from "@/components/atoms/ProgressBar";
import { Radio } from "@/components/atoms/Radio";
import { Skeleton } from "@/components/atoms/Skeleton";
import { ActionError } from "@/components/molecules/ActionError";
import { useConfirm } from "@/components/molecules/ConfirmDialog";
import {
  DataTable,
  SubRow,
  TableBody,
  TableCell,
  TableHeaderCell,
} from "@/components/molecules/DataTable";
import { ErrorState } from "@/components/molecules/ErrorState";
import { SectionHead } from "@/components/molecules/SectionHead";
import { SkeletonGroup } from "@/components/molecules/SkeletonGroup";
import { PageHeader } from "@/components/templates/Page";
import { t } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { cn } from "@/lib/cn";
import {
  errorCorrelationId,
  errorMessage,
  workerFailureKey,
} from "@/lib/error-message";
import { Link, useRouter } from "@/lib/navigation";
import { useNow } from "@/lib/use-now";
import { routes } from "@/lib/routes";
import { createTarget, startTraining, terminateRun } from "@/services/training";
import type {
  Checkpoint,
  Run,
  TrainingParams,
  TrainingTarget,
} from "@/services/training";
import { updateWorkflow } from "@/services/workflows";
import type { Workflow, WorkflowDetail } from "@/services/workflows";
import { useJobsInFlight } from "@/store/jobs";

import {
  estimateTraining,
  formatMinutes,
  latestRunForTarget,
  resolveTotalSteps,
} from "../wizard/training-model";
import { useRuns } from "../wizard/use-runs";
import { useTargets } from "../wizard/use-targets";
import type { SaveState } from "../wizard/WizardShell";
import { runPercent, secondsLeft, trainPhase } from "./train-stage-model";
import { TestPanel } from "./TestPanel";
import { workerActivity } from "./worker-activity";
import { WorkerActivityLine } from "./WorkerActivityLine";

/** How often a waiting run's clock ticks. */
const ACTIVITY_CLOCK_MS = 1000;

/** Civitai's checkpoint listing, so the creator can look for one to train on. */
const CIVITAI_CHECKPOINTS_URL = "https://civitai.com/models?types=Checkpoint";

/** The site a checkpoint's page is on, named the way the creator knows it. */
function pageSite(pageUrl: string): string {
  return new URL(pageUrl).hostname.includes("civitai")
    ? "Civitai"
    : "Hugging Face";
}

type Busy = "choosing" | "starting" | "stopping" | "continuing" | null;
/** A failed action, shown next to the control that started it: the header's buttons or the checkpoint table. */
type ActionFailure = {
  cause: unknown;
  fallback: MessageKey;
  retry: () => void;
  at: "header" | "table";
};

export type TrainStageProps = {
  workflow: WorkflowDetail;
  applyWorkflow: (updated: Workflow) => void;
  setSaveState: (state: SaveState) => void;
  /** Re-reads the LoRA, so the stage rail marks Train done the moment a run finishes. */
  refresh?: () => Promise<void>;
};

/**
 * The Train stage (specs/010-redesign US3, design/studio-redesign.html → Train): one
 * checkpoint per LoRA chosen from its family, its time estimate, live progress and Stop,
 * and once trained, the Test section (FR-017 to FR-020).
 */
export function TrainStage({
  workflow,
  applyWorkflow,
  setSaveState,
  refresh,
}: TrainStageProps) {
  const router = useRouter();
  const { confirm } = useConfirm();
  const {
    status,
    targets,
    catalog,
    error: loadError,
    reload,
  } = useTargets(workflow.id);
  const {
    status: runsStatus,
    runs,
    error: runsError,
    reload: reloadRuns,
  } = useRuns(workflow.id);
  const { reload: reloadJobs } = useJobsInFlight();
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<ActionFailure | null>(null);
  // The checkpoint just clicked, shown as chosen while the server records it; a
  // controlled radio would otherwise spring back until the save returned.
  const [pendingCheckpointId, setPendingCheckpointId] = useState<string | null>(
    null,
  );

  // A LoRA from before one-checkpoint-per-LoRA may hold several targets; it shows the
  // first and names the others (research R6).
  const [target, ...earlier] = targets;
  if (pendingCheckpointId && target?.checkpointId === pendingCheckpointId)
    setPendingCheckpointId(null);
  const chosenCheckpointId =
    pendingCheckpointId ?? target?.checkpointId ?? null;
  const targetRuns = target
    ? runs.filter((run) => run.targetId === target.id)
    : [];
  const phase = trainPhase(targetRuns);
  // Training that finishes while the screen is open plays its arrival: the Trained badge
  // settles and the Test section rises in. A LoRA opened already trained stays still.
  const [seenPhase, setSeenPhase] = useState(phase);
  const [trainedWhileOpen, setTrainedWhileOpen] = useState(false);
  if (phase !== seenPhase) {
    setSeenPhase(phase);
    setTrainedWhileOpen(seenPhase === "training" && phase === "trained");
  }
  const previousPhase = useRef(phase);
  useEffect(() => {
    if (phase === "trained" && previousPhase.current === "training") void refresh?.();
    previousPhase.current = phase;
  }, [phase, refresh]);
  const latest = target ? latestRunForTarget(runs, target.id) : null;
  const family = workflow.family ?? target?.family ?? null;
  const checkpoints = (catalog?.data ?? []).filter(
    (checkpoint) => !family || checkpoint.family === family,
  );
  const imageCount = workflow.itemSummary.total;

  function paramsFor(checkpoint: Checkpoint): TrainingParams | null {
    if (target?.checkpointId === checkpoint.id) return target.params;
    return (
      (catalog?.defaults[checkpoint.family] as TrainingParams | undefined) ??
      null
    );
  }

  function minutesFor(checkpoint: Checkpoint): string | null {
    const params = paramsFor(checkpoint);
    return params
      ? formatMinutes(
          estimateTraining(
            checkpoint.family,
            resolveTotalSteps(imageCount, params),
          ).seconds,
        )
      : null;
  }

  /**
   * Runs one action, keeping its failure (and how to retry it) for the message next to
   * its control. Only choosing a checkpoint saves the LoRA, so only it reports to the
   * header's save state; starting, stopping and moving on are actions, not edits.
   */
  async function run(
    nextBusy: Exclude<Busy, null>,
    fallback: MessageKey,
    retry: () => void,
    action: () => Promise<void>,
  ) {
    const saves = nextBusy === "choosing";
    setBusy(nextBusy);
    setError(null);
    if (saves) setSaveState("saving");
    try {
      await action();
      if (saves) setSaveState("saved");
    } catch (cause) {
      if (saves) setSaveState("error");
      setError({
        cause,
        fallback,
        retry,
        at: nextBusy === "choosing" ? "table" : "header",
      });
    } finally {
      setBusy(null);
    }
  }

  const choose = (checkpoint: Checkpoint) => {
    setPendingCheckpointId(checkpoint.id);
    return run(
      "choosing",
      "train.choose_error",
      () => void choose(checkpoint),
      async () => {
        try {
          await createTarget(workflow.id, { checkpoint_id: checkpoint.id });
        } catch (cause) {
          setPendingCheckpointId(null);
          throw cause;
        }
        reload();
      },
    );
  };

  const train = () =>
    run(
      "starting",
      "train.start_error",
      () => void train(),
      async () => {
        await startTraining(workflow.id, { target_ids: [target!.id] });
        reloadRuns();
        // So the header's jobs menu lists the new run now, not at its next poll.
        reloadJobs();
      },
    );

  async function stop() {
    if (!latest || !target) return;
    const confirmed = await confirm({
      title: t("train.stop_confirm", {
        name: target.checkpointDisplay ?? target.checkpointId,
      }),
      body: t("train.stop_body"),
      confirmLabel: t("train.stop"),
    });
    if (!confirmed) return;
    await run(
      "stopping",
      "train.stop_error",
      () => void stop(),
      async () => {
        await terminateRun(latest.id);
        reloadRuns();
      },
    );
  }

  const continueToPublish = () =>
    run(
      "continuing",
      "train.continue_error",
      () => void continueToPublish(),
      async () => {
        applyWorkflow(
          await updateWorkflow(workflow.id, { current_step: "deliver" }),
        );
        router.push(routes.studioStage(workflow.id, "publish"), { viewTransition: true });
      },
    );

  const targetName = target?.checkpointDisplay ?? target?.checkpointId ?? "";
  const targetCheckpoint =
    checkpoints.find((checkpoint) => checkpoint.id === target?.checkpointId) ??
    null;
  // Until the runs are known, Train cannot say whether this LoRA is untrained, training
  // or done, so it offers no action rather than the wrong one (a second paid run).
  const runsKnown = runsStatus === "ready";
  const selectable =
    runsKnown && phase === "choose" && busy === null && earlier.length === 0;
  // After a failed or stopped run, the primary action says it trains again.
  const retrying =
    latest?.status === "failed" || latest?.status === "terminated";
  const paramsHref = routes.settings("training", { family: family ?? undefined });
  const primary =
    phase === "training" ? (
      <>
        {latest ? <RunActivityLine run={latest} /> : null}
        <Button busy={busy === "stopping"} onClick={() => void stop()}>
          {t("train.stop")}
        </Button>
      </>
    ) : phase === "trained" ? (
      <Button
        variant="primary"
        busy={busy === "continuing"}
        onClick={() => void continueToPublish()}
      >
        {busy === "continuing" ? t("train.continuing") : t("train.continue")}
      </Button>
    ) : (
      <Button
        variant="primary"
        busy={busy === "starting"}
        disabled={busy === "choosing" || !target}
        onClick={() => void train()}
      >
        {target
          ? t(retrying ? "train.train_again" : "train.train_for", {
              name: targetName,
              time: (targetCheckpoint && minutesFor(targetCheckpoint)) ?? "—",
            })
          : t("train.pick")}
      </Button>
    );

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <PageHeader
        title={t("train.title")}
        className="mb-0"
        actions={
          status === "ready" && runsKnown ? (
            <div className="grid justify-items-end gap-1">
              <div className="flex flex-wrap items-center justify-end gap-2">
                {primary}
              </div>
              {error?.at === "header" ? (
                <ActionError
                  error={error.cause}
                  fallbackKey={error.fallback}
                  onRetry={error.retry}
                  align="end"
                  className="max-w-(--measure)"
                />
              ) : null}
            </div>
          ) : null
        }
      />

      <Card className="grid grid-cols-[minmax(0,1fr)] gap-3">
        <SectionHead
          as="h2"
          title={t("train.checkpoints")}
          trail={
            <span className="flex flex-wrap items-center gap-x-3">
              <a
                href={CIVITAI_CHECKPOINTS_URL}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1"
              >
                {t("train.browse_civitai")}
                <ExternalLink aria-hidden className="size-(--icon-size-xs)" />
              </a>
              <Link href={paramsHref}>{t("train.params_link")}</Link>
            </span>
          }
        />
        {status === "loading" ? (
          <SkeletonGroup>
            <Skeleton className="h-[calc(var(--spacing-6)*2)] w-full" />
          </SkeletonGroup>
        ) : status === "error" ? (
          <ErrorState
            title={errorMessage(loadError, "train.load_error")}
            correlationId={errorCorrelationId(loadError)}
            onRetry={reload}
          />
        ) : (
          <>
            {runsStatus === "error" ? (
              <ErrorState
                title={errorMessage(runsError, "train.runs_load_error")}
                correlationId={errorCorrelationId(runsError)}
                onRetry={reloadRuns}
              />
            ) : null}
            {error?.at === "table" ? (
              <ActionError
                error={error.cause}
                fallbackKey={error.fallback}
                onRetry={error.retry}
              />
            ) : null}
            <DataTable>
              <thead>
                <tr>
                  <TableHeaderCell className="w-(--icon-size-lg)" />
                  <TableHeaderCell>
                    {t("train.table_checkpoint")}
                  </TableHeaderCell>
                  <TableHeaderCell className="max-md:hidden">
                    {t("train.table_recipe")}
                  </TableHeaderCell>
                  <TableHeaderCell className="text-right max-sm:hidden">
                    {t("train.table_time")}
                  </TableHeaderCell>
                  <TableHeaderCell className="max-sm:hidden">
                    {t("train.table_status")}
                  </TableHeaderCell>
                </tr>
              </thead>
              <TableBody>
                {checkpoints.map((checkpoint) => {
                  const chosen = chosenCheckpointId === checkpoint.id;
                  const params = paramsFor(checkpoint);
                  const time = minutesFor(checkpoint);
                  const timeText = time ? t("train.time", { time }) : "—";
                  const runStatus =
                    chosen && latest ? (
                      <RunStatus
                        run={latest}
                        paramsHref={paramsHref}
                        settling={trainedWhileOpen}
                      />
                    ) : null;
                  const radioId = `checkpoint-${checkpoint.id}`;
                  return (
                    // A pointer can pick a checkpoint anywhere on its row. The keyboard
                    // keeps the radio group's own arrow keys, so the row has no key handler.
                    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
                    <tr
                      key={checkpoint.id}
                      className={cn(
                        chosen && "bg-accent",
                        selectable && "cursor-pointer hover:bg-accent",
                      )}
                      onClick={(event) => {
                        if (
                          !selectable ||
                          chosen ||
                          (event.target as Element).closest("a, input, label")
                        )
                          return;
                        void choose(checkpoint);
                      }}
                    >
                      <TableCell>
                        {/* A coarse pointer gets a fingertip-sized target around the radio. */}
                        <label
                          htmlFor={radioId}
                          className="inline-flex items-center justify-center pointer-coarse:size-(--touch-target-min)"
                        >
                          <Radio
                            id={radioId}
                            name="checkpoint"
                            aria-label={checkpoint.display}
                            checked={chosen}
                            disabled={!selectable}
                            onChange={() => void choose(checkpoint)}
                          />
                        </label>
                      </TableCell>
                      <TableCell>
                        <label
                          htmlFor={radioId}
                          className={cn(
                            "font-medium",
                            selectable && "cursor-pointer",
                          )}
                        >
                          {checkpoint.display}
                        </label>{" "}
                        {checkpoint.pageUrl ? (
                          <a
                            href={checkpoint.pageUrl}
                            target="_blank"
                            rel="noreferrer"
                            aria-label={t("train.checkpoint_page", {
                              name: checkpoint.display,
                              site: pageSite(checkpoint.pageUrl),
                            })}
                            className="inline-flex items-center gap-1 text-caption"
                          >
                            {pageSite(checkpoint.pageUrl)}
                            <ExternalLink
                              aria-hidden
                              className="size-(--icon-size-xs)"
                            />
                          </a>
                        ) : null}
                        {chosen && target ? (
                          <SubRow className="font-mono break-all">{`${target.outputName}.safetensors`}</SubRow>
                        ) : null}
                        {/* A phone has no room for the Time and Status columns, so the row's own line carries them. */}
                        <SubRow className="sm:hidden">
                          {runStatus ?? (
                            <span className="tabular-nums">{timeText}</span>
                          )}
                        </SubRow>
                      </TableCell>
                      <TableCell className="text-caption text-muted-foreground tabular-nums max-md:hidden">
                        {params
                          ? t("train.recipe", {
                              epochs: params.epochs,
                              dim: params.network_dim,
                              lr: params.lr,
                              resolution: params.resolution,
                            })
                          : "—"}
                      </TableCell>
                      <TableCell className="text-right whitespace-nowrap text-muted-foreground tabular-nums max-sm:hidden">
                        {timeText}
                      </TableCell>
                      <TableCell className="max-sm:hidden">
                        {runStatus}
                      </TableCell>
                    </tr>
                  );
                })}
              </TableBody>
            </DataTable>
          </>
        )}
        {earlier.length > 0 ? (
          <p className="m-0 text-caption text-muted-foreground">
            {t("train.legacy_note", {
              names: earlier
                .map(
                  (each: TrainingTarget) =>
                    each.checkpointDisplay ?? each.checkpointId,
                )
                .join(", "),
            })}
          </p>
        ) : null}
      </Card>

      {phase === "trained" && target ? (
        <div
          data-arrived={trainedWhileOpen ? "" : undefined}
          className="grid grid-cols-[minmax(0,1fr)] data-arrived:animate-rise data-arrived:[animation-delay:var(--stagger-step)] motion-reduce:animate-none"
        >
          <TestPanel
            workflowId={workflow.id}
            triggerWord={workflow.triggerWord}
            target={target}
          />
        </div>
      ) : null}
    </div>
  );
}

function RunStatus({
  run,
  paramsHref,
  settling,
}: {
  run: Run;
  paramsHref: string;
  /** The run finished while the screen was open, so its badge settles into place. */
  settling: boolean;
}) {
  if (run.status === "succeeded")
    return (
      <Badge
        intent="ok"
        className={cn(settling && "animate-settle motion-reduce:animate-none")}
      >
        {t("train.status_trained")}
      </Badge>
    );
  if (run.status === "terminated")
    return <Badge>{t("train.status_stopped")}</Badge>;
  if (run.status === "failed") {
    return (
      <span className="grid justify-items-start gap-1">
        <Badge intent="bad">{t("train.status_failed")}</Badge>
        <span className="max-w-[calc(var(--table-col-lg)*1.5)] text-caption text-destructive">
          {/* The copy names Training parameters as `{link}`, so the place is a link there. */}
          {t(workerFailureKey(run.error, "training"))
            .split("{link}")
            .flatMap((part, index) =>
              index === 0
                ? [part]
                : [
                    <Link key={index} href={paramsHref}>
                      {t("train.params_link")}
                    </Link>,
                    part,
                  ],
            )}
        </span>
      </span>
    );
  }
  return <RunActivity run={run} />;
}

function roundedPercent(run: Run): number | null {
  const measured = runPercent(run);
  return measured === null ? null : Math.round(measured);
}

/** A training run's progress in words, e.g. "Epoch 4 of 10 · 42% · ~5 min left". */
function trainingProgressText(run: Run): string {
  const pct = roundedPercent(run);
  const left = secondsLeft(run);
  const epoch = run.progress?.epoch ?? 0;
  const total = run.progress?.total ?? null;
  return pct === null
      ? "0%"
      : total === null
        ? left === null
          ? `${pct}%`
          : t("train.progress", { pct, time: formatMinutes(left) })
        : left === null
        ? t("train.epoch_progress", { epoch, total, pct })
        : t("train.epoch_progress_left", {
            epoch,
            total,
            pct,
            time: formatMinutes(left),
          });
}

/** The header's one line for a run on its way, worded as the table's status reads. */
function RunActivityLine({ run }: { run: Run }) {
  const now = useNow(ACTIVITY_CLOCK_MS);
  const activity = workerActivity(run, now);
  if (!activity) return null;
  return (
    <WorkerActivityLine
      activity={activity}
      working={trainingProgressText(run)}
      className="text-200"
    />
  );
}

/** A run still on its way: waiting for a GPU, getting ready, training or saving. */
function RunActivity({ run }: { run: Run }) {
  const now = useNow(ACTIVITY_CLOCK_MS);
  const activity = workerActivity(run, now);
  if (!activity) return null;
  const pct = roundedPercent(run);
  return (
    <span aria-live="polite" className="grid min-w-(--table-col-sm) gap-1">
      <WorkerActivityLine
        activity={activity}
        working={trainingProgressText(run)}
      />
      {activity.kind === "working" && pct !== null ? (
        <ProgressBar intent="info" value={pct} label={`${pct}%`} active />
      ) : null}
    </span>
  );
}
