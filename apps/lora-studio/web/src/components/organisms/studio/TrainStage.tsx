import { useEffect, useRef, useState } from "react";
import type { Ref } from "react";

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
import { HelpTip } from "@/components/molecules/HelpTip";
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
import { MenuControl, MenuPop } from "@/components/molecules/MenuPop";
import { createTarget, shipRun, startTraining, terminateRun } from "@/services/training";
import type {
  Checkpoint,
  Run,
  TrainingParams,
  TrainingTarget,
} from "@/services/training";
import { updateWorkflow } from "@/services/workflows";
import type { Workflow, WorkflowDetail } from "@/services/workflows";
import { useJobsInFlight } from "@/store/jobs";
import { useConnections } from "@/lib/use-connections";

import {
  estimateTraining,
  formatLearningRate,
  formatMinutes,
  formatUsd,
  latestRunForTarget,
  resolveTotalSteps,
} from "../wizard/training-model";
import { useRuns } from "../wizard/use-runs";
import { useTargets } from "../wizard/use-targets";
import type { SaveState } from "../wizard/WizardShell";
import { OwnPromptPanel } from "./OwnPromptPanel";
import { STICKY_STAGE_HEADER, StageMainAction } from "./StageMainAction";
import { TestPromptCard } from "./TestPromptCard";
import { RESULTS_TITLE_ID, TrainResults } from "./TrainResults";
import type { Choice, LoraVersion } from "./train-results-model";
import { useTrainResults } from "./use-train-results";
import { VersionCompare } from "./VersionCompare";
import { runPercent, secondsLeft, trainPhase } from "./train-stage-model";
import { workerActivity } from "./worker-activity";
import { WorkerActivityLine } from "./WorkerActivityLine";
import { ConnectAction } from "./ConnectAction";
import { CARD_HEADING, TEXT_LINK } from "./card-text";

const formatCount = (count: number) => new Intl.NumberFormat("en-US").format(count);

/** How often a waiting run's clock ticks. */
const ACTIVITY_CLOCK_MS = 1000;

/** Civitai's checkpoint listing, so the creator can look for one to train on. */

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
 * The Train stage: one checkpoint per LoRA chosen from its family, its time estimate,
 * live progress and Stop, and once a version is trained, its results: the renders to
 * rate, the fix for a thumbs-down, the creator's own prompts, and Continue to publish.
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
  const results = useTrainResults({ workflow, target: target ?? null, runs });
  const trained = results.versions.length > 0;

  function paramsFor(checkpoint: Checkpoint): TrainingParams | null {
    if (target?.checkpointId === checkpoint.id) return target.params;
    return (
      (catalog?.defaults[checkpoint.family] as TrainingParams | undefined) ??
      null
    );
  }

  /** What training on a checkpoint takes before it is pressed: time, cost and steps. */
  function estimateFor(checkpoint: Checkpoint): { cost: string; steps: string } | null {
    const params = paramsFor(checkpoint);
    if (!params) return null;
    const steps = resolveTotalSteps(imageCount, params);
    const estimate = estimateTraining(checkpoint.family, steps);
    return {
      cost: t("train.summary_cost_value", { time: formatMinutes(estimate.seconds), usd: formatUsd(estimate.usd) }),
      steps: t("train.estimate_steps", { steps: formatCount(steps) }),
    };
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
        revealProgress.current = true;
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

  /**
   * Ships a checkpoint and weight. Publish lists the shipped run's file and the
   * workflow's weight, so a pick writes whichever of the two changed.
   */
  async function pick(choice: Choice, version: LoraVersion | null = results.current) {
    if (!target || !version) return;
    if (target.shippedRunId !== version.runId || target.shippedEpoch !== choice.epoch) {
      await shipRun(target.id, version.runId, choice.epoch);
      reload();
    }
    if (workflow.recommendedWeight !== choice.weight) {
      applyWorkflow(await updateWorkflow(workflow.id, { recommended_weight: choice.weight }));
    }
  }

  const continueToPublish = () =>
    run(
      "continuing",
      "train.continue_error",
      () => void continueToPublish(),
      async () => {
        await pick(results.picked);
        await goToPublish();
      },
    );

  async function goToPublish() {
    applyWorkflow(await updateWorkflow(workflow.id, { current_step: "deliver" }));
    router.push(routes.studioStage(workflow.id, "publish"), { viewTransition: true });
  }

  /** Rate first: the first render of the picked checkpoint without a thumb, scrolled to and focused. */
  function rateFirst() {
    const unrated = document.querySelector<HTMLElement>("[data-unrated]");
    unrated?.scrollIntoView?.({ block: "center" });
    unrated?.querySelector("button")?.focus({ preventScroll: true });
  }
  const rateFirstPressed = useRef(false);

  // A run just started from this screen: once its progress card is drawn, the card is
  // scrolled to and takes focus, since the control that started it is gone.
  const progressCard = useRef<HTMLDivElement>(null);
  const revealProgress = useRef(false);
  useEffect(() => {
    if (phase !== "training" || !revealProgress.current) return;
    const card = progressCard.current;
    if (!card) return;
    revealProgress.current = false;
    card.scrollIntoView?.({ block: "start" });
    card.focus({ preventScroll: true });
  }, [phase]);

  // When the run ends, its card goes. If focus was in it, focus moves to the results'
  // heading rather than falling to the page. Focus is tracked as it moves, since a card
  // that is removed fires no blur to say focus left it.
  const focusInProgress = useRef(false);
  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      focusInProgress.current = Boolean(progressCard.current?.contains(event.target as Node));
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, []);
  useEffect(() => {
    if (phase === "training" || !focusInProgress.current) return;
    focusInProgress.current = false;
    document.getElementById(RESULTS_TITLE_ID)?.focus();
  }, [phase]);

  const targetName = target?.checkpointDisplay ?? target?.checkpointId ?? "";
  // Until the runs are known, Train cannot say whether this LoRA is untrained, training
  // or done, so it offers no action rather than the wrong one (a second paid run).
  const runsKnown = runsStatus === "ready";
  const selectable =
    runsKnown && phase === "choose" && busy === null && earlier.length === 0;
  // After a failed or stopped run, the primary action says it trains again.
  const retrying =
    latest?.status === "failed" || latest?.status === "terminated";
  const paramsHref = routes.settings("training", { family: family ?? undefined });
  const connections = useConnections();
  const continueLabel = busy === "continuing" ? t("train.continuing") : t("train.continue");
  const continueButton =
    results.unrated > 0 && busy === null ? (
      <MenuPop
        onCloseAutoFocus={(event) => {
          if (!rateFirstPressed.current) return;
          rateFirstPressed.current = false;
          event.preventDefault();
          rateFirst();
        }}
        trigger={<Button variant="primary">{continueLabel}</Button>}
      >
        <div className="grid max-w-(--panel-width) gap-2 p-2">
          <p className="m-[0px] text-200 leading-tight">
            {t("train.unrated_confirm", {
              unrated: results.unrated,
              total: results.total,
              epoch: results.picked.epoch,
              weight: results.picked.weight.toFixed(1),
            })}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <MenuControl
              onSelect={() => {
                rateFirstPressed.current = true;
              }}
            >
              <Button size="sm">{t("train.rate_first")}</Button>
            </MenuControl>
            <MenuControl onSelect={() => void continueToPublish()}>
              <Button variant="primary" size="sm">
                {t("train.publish_anyway")}
              </Button>
            </MenuControl>
          </div>
        </div>
      </MenuPop>
    ) : (
      <Button
        variant="primary"
        busy={busy === "continuing"}
        disabled={busy !== null && busy !== "continuing"}
        onClick={() => void continueToPublish()}
      >
        {continueLabel}
      </Button>
    );
  const primary =
    phase === "training" ? (
      <>
        {latest ? <RunActivityLine run={latest} /> : null}
        <Button busy={busy === "stopping"} onClick={() => void stop()}>
          {t("train.stop")}
        </Button>
        {trained ? (
          <Button variant="primary" disabled aria-describedby="continue-blocked">
            {t("train.continue")}
          </Button>
        ) : null}
      </>
    ) : trained ? (
      continueButton
    ) : !connections.runpod ? (
      <ConnectAction service="runpod" />
    ) : (
      <Button
        variant="primary"
        busy={busy === "starting"}
        disabled={busy === "choosing" || !target}
        onClick={() => void train()}
      >
        {target
          ? retrying
            ? t("train.train_again")
            : t("train.train_for", { name: targetName })
          : t("train.pick")}
      </Button>
    );

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      {/* The header stays in view while the creator rates down the page, so Continue to
          publish is always one press away. Below `lg` the action is pinned at the bottom. */}
      <div className={STICKY_STAGE_HEADER}>
        <PageHeader
          title={t("train.title")}
          className="mb-0"
          actions={
            status === "ready" && runsKnown ? (
              <div className="grid justify-items-end gap-1">
                <StageMainAction>
                  <div className="flex flex-wrap items-center justify-end gap-2 max-lg:*:flex-1">
                    {primary}
                  </div>
                </StageMainAction>
                {phase === "training" && trained ? (
                  <p id="continue-blocked" className="m-[0px] text-caption text-muted-foreground">
                    {t("train.continue_blocked")}
                  </p>
                ) : null}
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
      </div>

      {phase === "training" && latest && target ? (
        <TrainingProgress
          ref={progressCard}
          run={latest}
          target={target}
          imageCount={imageCount}
          version={latest.runNumber}
        />
      ) : null}

      {trained && target && results.versions.length > 1 ? (
        <VersionCompare
          versions={results.versions}
          batches={results.batches}
          target={target}
          weight={results.picked.weight}
          ratingsOf={results.ratingsOf}
          onPublishNew={async (version, epoch) => {
            await pick({ epoch, weight: results.picked.weight }, version);
            await goToPublish();
          }}
          onKeepOld={(version, epoch) => pick({ epoch, weight: results.picked.weight }, version)}
        />
      ) : null}

      {trained && target ? (
        <TrainResults
          workflow={workflow}
          target={target}
          runs={runs}
          results={results}
          onPick={(choice) => pick(choice)}
          onTrainStarted={() => {
            revealProgress.current = true;
            reloadRuns();
            reloadJobs();
          }}
        />
      ) : null}

      {trained && target && connections.runpod ? (
        <OwnPromptPanel
          workflowId={workflow.id}
          target={target}
          batches={results.batches}
          onRendered={results.reload}
        />
      ) : null}

      <Card className="grid grid-cols-[minmax(0,1fr)] gap-3">
        <SectionHead
          title={<h2 className={CARD_HEADING}>{t("train.checkpoints")}</h2>}
          trail={
            <Link href={paramsHref} className={TEXT_LINK}>
              {t("train.params_link")}
            </Link>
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
                  const estimate = estimateFor(checkpoint);
                  const estimateText = estimate ? (
                    <>
                      {estimate.cost}
                      <SubRow className="tabular-nums">{estimate.steps}</SubRow>
                    </>
                  ) : (
                    "—"
                  );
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
                     
                    <tr
                      key={checkpoint.id}
                      className={cn(
                        // The choice is marked by its radio and a bar down the row's left edge;
                        // the row keeps the card's surface, so its links keep their contrast.
                        chosen && "[&>td:first-child]:shadow-[inset_var(--border-2)_0_0_0_var(--foreground)]",
                        selectable && !chosen && "cursor-pointer hover:bg-accent",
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
                            className={cn(TEXT_LINK, "inline-flex items-center gap-1")}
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
                            <span className="tabular-nums">{estimate?.cost ?? "—"}</span>
                          )}
                        </SubRow>
                      </TableCell>
                      <TableCell className="text-caption text-muted-foreground tabular-nums max-md:hidden">
                        {params
                          ? t("train.recipe", {
                              epochs: params.epochs,
                              dim: params.network_dim,
                              lr: formatLearningRate(params.lr),
                              resolution: params.resolution,
                            })
                          : "—"}
                      </TableCell>
                      <TableCell className="text-right whitespace-nowrap text-muted-foreground tabular-nums max-sm:hidden">
                        {estimateText}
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

      <TestPromptCard workflow={workflow} applyWorkflow={applyWorkflow} setSaveState={setSaveState} />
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
  // While a run is on its way, its progress card and the header carry the progress.
  return <Badge intent="info">{t("train.status_training")}</Badge>;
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

/**
 * A version on its way: how far it has got, what it learns from and with which
 * settings, by their technical names, and what it costs.
 */
function TrainingProgress({
  ref,
  run,
  target,
  imageCount,
  version,
}: {
  ref: Ref<HTMLDivElement>;
  run: Run;
  target: TrainingTarget;
  imageCount: number;
  version: number;
}) {
  const params = (run.trainedWith?.params as TrainingParams | undefined) ?? target.params;
  const photoRepeats = run.trainedWith?.photoRepeats ?? 0;
  const totalSteps = run.progress?.totalSteps ?? resolveTotalSteps(imageCount, params);
  const estimate = estimateTraining(target.family, totalSteps);
  const epoch = run.progress?.epoch ?? 0;
  const pct = roundedPercent(run);
  const step = run.progress?.step ?? null;
  return (
    <Card
      ref={ref}
      tabIndex={-1}
      className="grid grid-cols-[minmax(0,1fr)] gap-3 scroll-mt-3 lg:scroll-mt-[calc(var(--spacing-6)*2)]"
      aria-live="polite"
    >
      <h2 className={CARD_HEADING}>{t("train.progress_title", { version })}</h2>
      <p className="m-[0px] text-300 font-semibold tabular-nums">
        {step !== null && run.progress?.total
          ? t("train.progress_steps", {
              epoch,
              total: run.progress.total,
              step: formatCount(step),
              steps: formatCount(totalSteps),
            })
          : t("train.progress_starting")}
      </p>
      {pct !== null ? <ProgressBar intent="info" value={pct} label={`${pct}%`} active /> : null}
      <dl className="m-[0px] grid grid-cols-2 gap-x-4 gap-y-2 text-200 sm:grid-cols-4">
        {(
          [
            ["train.summary_dataset", "train.summary_dataset_help", photoRepeats > 0 ? t("train.summary_images_photo", { count: imageCount, repeats: photoRepeats }) : t("train.summary_images", { count: imageCount })],
            ["train.summary_base", "train.summary_base_help", target.checkpointDisplay ?? target.checkpointId],
            ["train.summary_rank", "train.summary_rank_help", String(params.network_dim)],
            ["train.summary_lr", "train.summary_lr_help", formatLearningRate(params.lr)],
            ["train.summary_batch", "train.summary_batch_help", String(params.batch_size)],
            ["train.summary_save_every", "train.summary_save_every_help", t("train.summary_epochs", { count: params.save_every })],
            ["train.summary_steps", "train.summary_steps_help", formatCount(totalSteps)],
            ["train.summary_cost", "train.summary_cost_help", t("train.summary_cost_value", { time: formatMinutes(estimate.seconds), usd: formatUsd(estimate.usd) })],
          ] as const
        ).map(([termKey, helpKey, value]) => {
          const term = t(termKey);
          return (
            <div key={termKey} className="grid min-w-[0px] gap-1">
              <dt className="flex items-center gap-1 text-caption text-muted-foreground">
                <span>{term}</span>
                <HelpTip content={t(helpKey)} label={t("train.summary_help", { term })} />
              </dt>
              <dd className="m-[0px] [overflow-wrap:anywhere] tabular-nums">{value}</dd>
            </div>
          );
        })}
      </dl>
    </Card>
  );
}
