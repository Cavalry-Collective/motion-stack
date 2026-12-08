import { useState } from "react";

import { Badge } from "@/components/atoms/Badge";
import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { Skeleton } from "@/components/atoms/Skeleton";
import { ActionError } from "@/components/molecules/ActionError";
import { EmptyState } from "@/components/molecules/EmptyState";
import { ErrorState } from "@/components/molecules/ErrorState";
import { SkeletonGroup } from "@/components/molecules/SkeletonGroup";
import { PageHeader } from "@/components/templates/Page";
import { t } from "@/i18n";
import { errorCorrelationId, errorMessage } from "@/lib/error-message";
import { Link, useRouter } from "@/lib/navigation";
import { routes } from "@/lib/routes";
import { updateWorkflow } from "@/services/workflows";
import type { Workflow, WorkflowDetail } from "@/services/workflows";

import { useRuns } from "../wizard/use-runs";
import { useTargets } from "../wizard/use-targets";
import { TestPanel } from "./TestPanel";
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

  // A LoRA from before one-checkpoint-per-LoRA may hold several targets; Train shows the first.
  const [target] = targets;
  const trained = target ? trainPhase(runs.filter((run) => run.targetId === target.id)) === "trained" : false;

  async function continueToPublish() {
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

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <PageHeader
        title={t("review_stage.title")}
        description={ready && trained && target ? <Badge>{target.checkpointDisplay ?? target.checkpointId}</Badge> : null}
        className="mb-0"
        actions={
          ready && trained ? (
            <div className="grid justify-items-end gap-1">
              <Button busy={continuing} onClick={() => void continueToPublish()}>
                {continuing ? t("train.continuing") : t("review_stage.continue")}
              </Button>
              {continueError ? (
                <ActionError
                  error={continueError}
                  fallbackKey="review_stage.continue_error"
                  onRetry={() => void continueToPublish()}
                  align="end"
                  className="max-w-(--measure)"
                />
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
        <TestPanel workflowId={workflow.id} triggerWord={workflow.triggerWord} target={target} />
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
