import { useState } from "react";

import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { Skeleton } from "@/components/atoms/Skeleton";
import { ActionError } from "@/components/molecules/ActionError";
import { EmptyState } from "@/components/molecules/EmptyState";
import { ErrorState } from "@/components/molecules/ErrorState";
import { SkeletonGroup } from "@/components/molecules/SkeletonGroup";
import { PageHeader } from "@/components/templates/Page";
import { t, tCount } from "@/i18n";
import { errorCorrelationId, errorMessage } from "@/lib/error-message";
import { Link, useRouter } from "@/lib/navigation";
import { routes } from "@/lib/routes";
import { useConnections } from "@/lib/use-connections";
import { cn } from "@/lib/cn";
import { useConfirm } from "@/components/molecules/ConfirmDialog";
import { shipRun, startTraining } from "@/services/training";
import { updateWorkflow } from "@/services/workflows";
import type { Workflow, WorkflowDetail } from "@/services/workflows";

import { useRuns } from "../wizard/use-runs";
import { useTargets } from "../wizard/use-targets";
import { TestPanel } from "./TestPanel";
import type { LoraVersion, RatingSummary } from "./TestPanel";
import { trainPhase } from "./train-stage-model";

export type ReviewStageProps = {
  workflow: WorkflowDetail;
  applyWorkflow: (updated: Workflow) => void;
};

/**
 * The Review stage: render the trained LoRA with test prompts before publishing it. It
 * reads the same target and runs as Train, and renders only once a run has succeeded.
 */
export function ReviewStage({ workflow, applyWorkflow }: ReviewStageProps) {
  const router = useRouter();
  const { status, targets, error: loadError, reload } = useTargets(workflow.id);
  const { status: runsStatus, runs, error: runsError, reload: reloadRuns } = useRuns(workflow.id);
  const [continuing, setContinuing] = useState(false);
  const [continueError, setContinueError] = useState<unknown>(null);
  const { confirm } = useConfirm();
  const connections = useConnections();
  const [retraining, setRetraining] = useState(false);
  const [retrainError, setRetrainError] = useState<unknown>(null);
  const [summary, setSummary] = useState<RatingSummary>({ notes: 0, thumbsDown: 0, unrated: 0, total: 0 });
  const feedback = summary.notes + summary.thumbsDown;
  const unratedLine = summary.unrated > 0 ? tCount("review_stage.unrated_body", summary.unrated) : null;

  // A LoRA from before one-checkpoint-per-LoRA may hold several targets; Train shows the first.
  const [target] = targets;
  const trained = target ? trainPhase(runs.filter((run) => run.targetId === target.id)) === "trained" : false;
  // Every finished run is a version, newest first.
  const versions: LoraVersion[] = runs
    .filter((run) => run.targetId === target?.id && run.status === "succeeded")
    .sort((a, b) => b.runNumber - a.runNumber)
    .map((run) => ({ runId: run.id, runNumber: run.runNumber, createdAt: run.createdAt }));

  /**
   * A new version on the same dataset and checkpoint. It costs GPU time, so it asks
   * first, then opens Train to follow the run. Its test renders the same prompts as this
   * version, plus the ones rated here.
   */
  async function trainAgain() {
    if (!target) return;
    // Unrated renders tell the next run nothing, so the confirm says so first.
    const confirmed = await confirm({
      title: t("review_stage.again_confirm", { number: (versions[0]?.runNumber ?? 0) + 1 }),
      body: (
        <>
          {unratedLine ? <span className="block font-medium">{unratedLine}</span> : null}
          {t("review_stage.again_body")}
        </>
      ),
      confirmLabel: t(unratedLine ? "review_stage.train_anyway" : "train.train_again"),
      cancelLabel: unratedLine ? t("review_stage.rate_first") : undefined,
    });
    if (!confirmed) return;
    setRetraining(true);
    setRetrainError(null);
    try {
      await startTraining(workflow.id, { target_ids: [target.id] });
      router.push(routes.studioStage(workflow.id, "train"), { viewTransition: true });
    } catch (cause) {
      setRetrainError(cause);
    } finally {
      setRetraining(false);
    }
  }

  async function continueToPublish(asked = false) {
    if (!asked && unratedLine) {
      const confirmed = await confirm({
        title: t("review_stage.continue_confirm"),
        body: unratedLine,
        confirmLabel: t("review_stage.continue_anyway"),
        cancelLabel: t("review_stage.rate_first"),
      });
      if (!confirmed) return;
    }
    setContinuing(true);
    setContinueError(null);
    try {
      applyWorkflow(await updateWorkflow(workflow.id, { current_step: "deliver" }));
      router.push(routes.studioStage(workflow.id, "publish"), { viewTransition: true });
    } catch (cause) {
      setContinueError(cause);
    } finally {
      setContinuing(false);
    }
  }

  const ready = status === "ready" && runsStatus === "ready";

  // A thumbs-up suggests its weight for the listing, but never replaces one the creator chose.
  const [suggested, setSuggested] = useState(false);
  function suggestWeight(weight: number) {
    if (suggested || workflow.recommendedWeight !== null) return;
    if (!RECOMMENDED_WEIGHTS.some((each) => each === weight)) return;
    setSuggested(true);
    updateWorkflow(workflow.id, { recommended_weight: weight })
      .then(applyWorkflow)
      .catch(() => setSuggested(false));
  }

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <PageHeader
        title={t("review_stage.title")}
        className="mb-0"
        actions={
          ready && trained ? (
            <div className="grid justify-items-end gap-1">
              <div className="flex flex-wrap items-center justify-end gap-2">
                {connections.runpod ? (
                  <Button busy={retraining} disabled={continuing} onClick={() => void trainAgain()}>
                    {t(feedback > 0 ? "review_stage.retrain_with_notes" : "review_stage.train_again")}
                  </Button>
                ) : null}
                <Button variant="primary" busy={continuing} disabled={retraining} onClick={() => void continueToPublish()}>
                  {continuing ? t("train.continuing") : t("review_stage.continue")}
                </Button>
              </div>
              {continueError ? (
                <ActionError error={continueError} fallbackKey="review_stage.continue_error" onRetry={() => void continueToPublish(true)} align="end" />
              ) : retrainError ? (
                <ActionError error={retrainError} fallbackKey="train.start_error" onRetry={() => void trainAgain()} align="end" />
              ) : null}
            </div>
          ) : null
        }
      />
      {status === "error" ? (
        <ErrorState
          title={errorMessage(loadError, "train.load_error")}
          correlationId={errorCorrelationId(loadError)}
          onRetry={reload}
        />
      ) : runsStatus === "error" ? (
        <ErrorState
          title={errorMessage(runsError, "train.runs_load_error")}
          correlationId={errorCorrelationId(runsError)}
          onRetry={reloadRuns}
        />
      ) : !ready ? (
        <SkeletonGroup>
          <Skeleton className="h-[calc(var(--spacing-6)*6)] w-full rounded-2" />
        </SkeletonGroup>
      ) : trained && target ? (
        <TestPanel
          workflowId={workflow.id}
          triggerWord={workflow.triggerWord}
          target={target}
          onThumbsUp={suggestWeight}
          onSummary={setSummary}
          versions={versions}
          shippedRunId={target.shippedRunId}
          shippedEpoch={target.shippedEpoch}
          onShip={async (runId, epoch) => {
            await shipRun(target.id, runId, epoch);
            reload();
          }}
          decision={({ notes, thumbsDown }) => (
            <Card className="grid content-start gap-3">
              <h2 className="m-[0px] text-300 font-semibold">{t("review_stage.looks_right", { name: workflow.name })}</h2>
              <RecommendedWeight workflow={workflow} applyWorkflow={applyWorkflow} />
              {/* How far the rating has got, since Continue and Train again ask while any are left. */}
              <p className="m-[0px] text-200 text-muted-foreground">
                {summary.total > 0 ? t("review_stage.rated_progress", { rated: summary.total - summary.unrated, total: summary.total }) : null}
                {notes + thumbsDown > 0 ? ` ${tCount("review_stage.notes_count", notes, { down: thumbsDown })}` : null}
              </p>
            </Card>
          )}
        />
      ) : (
        <Card>
          <EmptyState
            title={t("review_stage.untrained_title")}
            description={t("review_stage.untrained_body")}
            action={<Link href={routes.studioStage(workflow.id, "train")}>{t("review_stage.go_train")}</Link>}
          />
        </Card>
      )}
    </div>
  );
}

const RECOMMENDED_WEIGHTS = [0.6, 0.8, 1.0] as const;

/**
 * The weight the listing recommends, saved as soon as it is picked. Nothing is picked
 * until the creator chooses, so the listing claims no weight it was not given.
 */
function RecommendedWeight({ workflow, applyWorkflow }: ReviewStageProps) {
  const [saving, setSaving] = useState<number | null>(null);
  const [error, setError] = useState<{ cause: unknown; retry: () => void } | null>(null);
  const chosen = saving ?? workflow.recommendedWeight;

  async function choose(weight: number) {
    setSaving(weight);
    setError(null);
    try {
      applyWorkflow(await updateWorkflow(workflow.id, { recommended_weight: weight }));
    } catch (cause) {
      setError({ cause, retry: () => void choose(weight) });
    } finally {
      setSaving(null);
    }
  }

  return (
    <div className="grid gap-1">
      <div className="flex flex-wrap items-center gap-2 max-sm:grid max-sm:grid-cols-3">
        <span id="recommended-weight-label" className="text-200 max-sm:col-span-3">
          {t("review_stage.weight_label")}
        </span>
        <div role="radiogroup" aria-labelledby="recommended-weight-label" className="contents">
          {RECOMMENDED_WEIGHTS.map((weight) => (
            <button
              key={weight}
              type="button"
              role="radio"
              aria-checked={chosen === weight}
              onClick={() => void choose(weight)}
              className={cn(
                "h-[36px] min-w-[52px] cursor-pointer rounded-control border px-2 text-200 tabular-nums",
                chosen === weight
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-card text-foreground hover:bg-accent",
              )}
            >
              {weight.toFixed(1)}
            </button>
          ))}
        </div>
      </div>
      {error ? <ActionError error={error.cause} fallbackKey="review_stage.weight_error" onRetry={error.retry} /> : null}
    </div>
  );
}
