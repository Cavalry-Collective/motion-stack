import { Fragment, useCallback, useEffect, useReducer, useState } from "react";
import type { ReactNode } from "react";

import { Button } from "@/components/atoms/Button";
import { Skeleton, SkeletonLine } from "@/components/atoms/Skeleton";
import { EmptyState } from "@/components/molecules/EmptyState";
import { ErrorState } from "@/components/molecules/ErrorState";
import { SkeletonGroup } from "@/components/molecules/SkeletonGroup";
import { PageHeader } from "@/components/templates/Page";
import { StudioLayout } from "@/components/templates/StudioLayout";
import { t } from "@/i18n";
import { cn } from "@/lib/cn";
import { Link, useNavigationState, useRouter } from "@/lib/navigation";
import { readCached, writeCached } from "@/lib/resource-cache";
import { routes } from "@/lib/routes";
import type { StudioStage, WizardSegment } from "@/lib/routes";
import { StaleHoldArea } from "@/lib/stale-hold";
import { useDocumentTitle } from "@/lib/use-document-title";
import { ApiError } from "@/services/api-error";
import { getWorkflow } from "@/services/workflows";
import type { Workflow, WorkflowDetail } from "@/services/workflows";

import type { SaveState, WizardShellChildProps } from "../wizard/WizardShell";
import { StepContentSkeleton } from "../wizard/WizardShellSkeleton";
import { StageRail, stageLabel } from "./StageRail";
import { CONTEXT_ROW_MIN_HEIGHT, RailContext, StudioHeader, trainedCheckpointLabel } from "./StudioHeader";
import { furthestReachableStage, isStageReachable, resolveStageSegment } from "./stage-model";
import { workflowCacheKey } from "./workflow-cache";

export type StudioShellChildProps = WizardShellChildProps & { segment: WizardSegment };

/** The card heights each stage opens with, so the placeholder has the stage's outline. */
const STAGE_SKELETON_CARDS: Record<StudioStage, string[]> = {
  subject: ["h-[calc(var(--spacing-6)*6.5)]", "h-[calc(var(--spacing-6)*3.75)]"],
  dataset: ["h-[calc(var(--spacing-6)*4)]"],
  train: ["h-[calc(var(--spacing-6)*4)]"],
  publish: ["h-[calc(var(--spacing-6)*4)]"],
};

/**
 * The stage while the LoRA loads: the context line, the stage's own title (known from
 * the address, so it is not a placeholder) and card-shaped blocks where the stage's
 * cards will land. A request that never answers ends in the error state, because every
 * GET has a deadline (services/http.ts `READ_TIMEOUT_MS`).
 */
function StudioStageSkeleton({ stage }: { stage: StudioStage }) {
  return (
    <>
      <div className={cn("flex items-center lg:hidden", CONTEXT_ROW_MIN_HEIGHT)}>
        <SkeletonLine className="h-3 w-[calc(var(--table-col-lg)+var(--spacing-6))] max-w-full" />
      </div>
      <SkeletonGroup className="gap-(--page-title-gap)">
        <PageHeader
          title={stageLabel(stage)}
          className="mb-0"
          actions={<SkeletonLine className="h-(--control-height) w-(--table-col-md)" />}
        />
        {STAGE_SKELETON_CARDS[stage].map((height) => (
          <Skeleton key={height} className={`${height} w-full rounded-2`} />
        ))}
      </SkeletonGroup>
    </>
  );
}


/** The LoRA on screen, and whether a fetch has confirmed it. */
type StudioView = {
  workflow: WorkflowDetail | null;
  /** False while `workflow` is the stored copy from a past visit. */
  confirmed: boolean;
  /** The stored copy drawn on entry, kept until the first fetch to compare against. */
  stored: WorkflowDetail | null;
  /** Bumped when the first fetch differs from the stored copy, to restart the stage. */
  generation: number;
  /** The stage and step the last fetch was made for. */
  loadedFor: string | null;
};

const EMPTY_VIEW: StudioView = { workflow: null, confirmed: false, stored: null, generation: 0, loadedFor: null };

type StudioViewAction =
  | { type: "loaded"; workflow: WorkflowDetail; viewKey: string }
  | { type: "applied"; workflow: Workflow };

/** A reload that left before the copy on screen. Equal times still apply. */
function snapshotIsOlder(incoming: string, current: string): boolean {
  const incomingAt = Date.parse(incoming);
  const currentAt = Date.parse(current);
  return Number.isFinite(incomingAt) && Number.isFinite(currentAt) && currentAt > incomingAt;
}

function studioViewReducer(view: StudioView, action: StudioViewAction): StudioView {
  if (action.type === "applied") {
    return view.workflow ? { ...view, workflow: { ...view.workflow, ...action.workflow } } : view;
  }
  // A photo upload re-reads the LoRA while a name save is still in flight. A reply
  // from before that save must not put the previous name back. The first fetch still
  // replaces a stored visit, which is the copy the screen is waiting to confirm.
  if (view.confirmed && view.workflow && snapshotIsOlder(action.workflow.updatedAt, view.workflow.updatedAt)) {
    return { ...view, stored: null, loadedFor: action.viewKey };
  }
  const differs = view.stored !== null && JSON.stringify(view.stored) !== JSON.stringify(action.workflow);
  return {
    workflow: action.workflow,
    confirmed: true,
    stored: null,
    generation: view.generation + (differs ? 1 : 0),
    loadedFor: action.viewKey,
  };
}

/**
 * What a screen passes in navigation state when it opens a stage with the LoRA already
 * in hand — the new-LoRA screen, right after it creates one — so the stage draws at
 * once and puts focus back on the field the creator was in.
 */
export type StudioHandoff = { workflow: WorkflowDetail; focus: string | null };

/**
 * The frame every studio stage renders in: it loads
 * the LoRA, keeps the address on a stage the LoRA has reached, works out which step of
 * the stage to show, and draws the stage rail and the context line around the board.
 *
 * It hands the board the same props the wizard shell did, plus the step it resolved, so
 * a stage whose own screen has not been built yet can run today's board unchanged.
 */
export function StudioShell({
  workflowId,
  stage,
  requestedStep,
  children,
}: {
  workflowId: string;
  stage: StudioStage;
  /** The `?step=` the address asked for; null when it named none. */
  requestedStep: string | null;
  children: (props: StudioShellChildProps) => ReactNode;
}) {
  const router = useRouter();
  const handoff = useNavigationState<StudioHandoff>();
  // A LoRA handed over, or else the one stored from the last visit, is shown until the
  // fetch below lands. The fetch still runs, so the screen never rests on either.
  const [view, dispatch] = useReducer(studioViewReducer, null, () => {
    if (handoff?.workflow?.id === workflowId) return { ...EMPTY_VIEW, workflow: handoff.workflow, confirmed: true };
    const stored = readCached<WorkflowDetail>(workflowCacheKey(workflowId)) ?? null;
    return { ...EMPTY_VIEW, workflow: stored, stored };
  });
  const { workflow, confirmed, generation, loadedFor } = view;
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [reloadToken, setReloadToken] = useState(0);
  const viewKey = `${stage}:${requestedStep ?? ""}`;

  useEffect(() => {
    if (workflow && confirmed) writeCached(workflowCacheKey(workflow.id), workflow);
  }, [workflow, confirmed]);

  useEffect(() => {
    let live = true;
    async function fetchWorkflow() {
      try {
        const loaded = await getWorkflow(workflowId);
        if (!live) return;
        dispatch({ type: "loaded", workflow: loaded, viewKey });
        setLoadError(null);
      } catch (cause) {
        if (!live) return;
        setLoadError(
          cause instanceof ApiError
            ? cause
            : new ApiError({ code: "UNKNOWN", message: t("studio.load_error"), status: 0 }),
        );
      }
    }
    void fetchWorkflow();
    return () => {
      live = false;
    };
  }, [workflowId, viewKey, reloadToken]);

  const refresh = useCallback(async () => {
    setReloadToken((token) => token + 1);
  }, []);

  const applyWorkflow = useCallback((updated: Workflow) => dispatch({ type: "applied", workflow: updated }), []);

  const current = workflow && workflow.id === workflowId ? workflow : null;
  const segment = current ? resolveStageSegment(stage, requestedStep, current) : null;
  useDocumentTitle([current?.name, stageLabel(stage), t("app.name")].filter(Boolean).join(" · "));

  // A stage the LoRA has not reached sends the address to the one it has. Only fresh
  // data may redirect: a workflow fetched for another view could be stale.
  useEffect(() => {
    if (!current || loadedFor !== viewKey) return;
    if (!isStageReachable(stage, current)) {
      router.replace(routes.studioStage(workflowId, furthestReachableStage(current)));
    }
  }, [current, loadedFor, viewKey, stage, workflowId, router]);

  const checkpoint = current ? trainedCheckpointLabel(current) : null;
  const rail = (
    <StageRail
      workflowId={workflowId}
      current={stage}
      workflow={current}
      context={
        current ? (
          <RailContext
            workflow={current}
            checkpoint={checkpoint}
            saveState={saveState}
            setSaveState={setSaveState}
            applyWorkflow={applyWorkflow}
          />
        ) : null
      }
    />
  );

  if (loadError) {
    return (
      <StudioLayout rail={rail}>
        {loadError.status === 404 ? (
          <EmptyState
            title={t("studio.not_found")}
            action={
              <Button asChild>
                <Link href={routes.workflows()}>{t("studio.back_home")}</Link>
              </Button>
            }
          />
        ) : (
          <ErrorState title={t("studio.load_error")} correlationId={loadError.correlationId} onRetry={refresh} />
        )}
      </StudioLayout>
    );
  }

  if (!current || !segment) {
    return (
      <StudioLayout rail={rail}>
        <StudioStageSkeleton stage={stage} />
      </StudioLayout>
    );
  }

  // Every stage is one screen whose parts lock one by one (Subject's fields, Dataset's
  // composition once images exist, Train's checkpoint once trained), so none is ever
  // disabled as a whole step.
  const childProps: StudioShellChildProps = {
    workflow: current,
    refresh,
    applyWorkflow,
    saveState,
    setSaveState,
    locked: false,
    segment,
  };
  const ready = isStageReachable(stage, current);

  return (
    <StudioLayout rail={rail}>
      <StaleHoldArea stale={!confirmed}>
        <StudioHeader
          workflow={current}
          saveState={saveState}
          setSaveState={setSaveState}
          applyWorkflow={applyWorkflow}
          checkpoint={checkpoint}
          className="lg:hidden"
        />
        {/* Keyed so a stage that copied a stored LoRA into its own state starts again
            from the fresh one when they differ. The box is what rises in when the
            creator moves to another stage (styles/globals.css); the gap repeats the
            layout's so the stage sits where it did. */}
        <div data-stage-body className="grid grid-cols-[minmax(0,1fr)] content-start gap-(--page-title-gap)">
          <Fragment key={generation}>{!ready ? <StepContentSkeleton segment={segment} /> : children(childProps)}</Fragment>
        </div>
      </StaleHoldArea>
    </StudioLayout>
  );
}
