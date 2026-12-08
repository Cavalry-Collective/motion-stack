import { formatList, t, tCount } from "@/i18n";
import { STUDIO_STAGES, segmentForWorkflowStep } from "@/lib/routes";
import type { StudioStage, WizardSegment } from "@/lib/routes";
import { workflowFamilyLabel } from "@/lib/workflow-labels";
import type { ItemSummary, Plan, SourceMode, WorkflowFamily } from "@/services/workflows";

import { isSegmentReachable, progressPath, resolveWizardSegment } from "../wizard/wizard-model";
import type { WizardProgress } from "../wizard/wizard-model";
import { DESTINATION_SITES } from "./DestinationHandoff";

/**
 * The studio's four stages over the wizard's step model (specs/010-redesign research
 * R1). The backend keeps its `current_step` values; this file is the one place that
 * says which stage each step belongs to, so the rail, the stage guard and the legacy
 * redirects agree.
 *
 * The trigger-word step sits under Dataset for now: today's flow reaches it after
 * captions, and filing it under Subject would send the creator back a stage. It moves
 * when Subject collects the trigger word itself (tasks US1).
 */
const SEGMENT_STAGE: Record<WizardSegment, StudioStage> = {
  start: "subject",
  model: "subject",
  source: "subject",
  references: "subject",
  upload: "subject",
  plan: "dataset",
  review: "dataset",
  captions: "dataset",
  trigger: "dataset",
  targets: "train",
  preview: "train",
  deliver: "publish",
};

export type StageStatus = "done" | "current" | "locked";

export function stageForSegment(segment: WizardSegment): StudioStage {
  return SEGMENT_STAGE[segment];
}

/** Maps a backend `current_step` (including the retired `runs`) onto its stage. */
export function stageForStep(step: string): StudioStage {
  return stageForSegment(segmentForWorkflowStep(step));
}

/** The steps a stage holds for this LoRA's source, in the order they are reached. */
export function stageSegments(stage: StudioStage, sourceMode: SourceMode | null): WizardSegment[] {
  return progressPath(sourceMode).filter((segment) => stageForSegment(segment) === stage);
}

/** The stage the LoRA has reached; every stage before it is reachable too. */
export function furthestReachableStage(progress: WizardProgress): StudioStage {
  const step = progress.currentStep === "source" ? "references" : progress.currentStep;
  return stageForStep(step);
}

export function isStageReachable(stage: StudioStage, progress: WizardProgress): boolean {
  return stageSegments(stage, progress.sourceMode).some((segment) => isSegmentReachable(segment, progress));
}

/**
 * What says a stage is finished beyond the step reached: Train once a run has succeeded,
 * Publish once any site holds the model's link (root CLAUDE.md "Publishing is a
 * hand-off"). Optional, so a caller with only the step still gets the step's answer.
 */
export type StageProgress = WizardProgress & { trained?: boolean; publishedOn?: readonly string[] };

export function stageStatus(stage: StudioStage, progress: StageProgress): StageStatus {
  const reached = STUDIO_STAGES.indexOf(furthestReachableStage(progress));
  const position = STUDIO_STAGES.indexOf(stage);
  if (position < reached) return "done";
  if (stage === "train" && progress.trained) return "done";
  if (stage === "publish" && (progress.publishedOn?.length ?? 0) > 0) return "done";
  return position === reached ? "current" : "locked";
}

/** How many of the four stages are finished; each one sets a piece of the stack mark. */
export function stagesDone(progress: StageProgress): number {
  return STUDIO_STAGES.filter((stage) => stageStatus(stage, progress) === "done").length;
}

/** Where a stage opens when no step is asked for: the furthest step reached inside it. */
export function stageEntrySegment(stage: StudioStage, progress: WizardProgress): WizardSegment {
  const segments = stageSegments(stage, progress.sourceMode);
  const reached = segments.filter((segment) => isSegmentReachable(segment, progress));
  return reached.at(-1) ?? segments[0];
}

/**
 * The step a stage shows. A requested `?step=` wins when it belongs to the stage, has
 * been reached, and needs no other step first; anything else falls back to the stage's
 * entry step, so a stale or hand-typed link still lands somewhere real.
 */
export function resolveStageSegment(
  stage: StudioStage,
  requested: string | null,
  workflow: WizardProgress,
): WizardSegment {
  const segments = stageSegments(stage, workflow.sourceMode);
  const candidate = segments.find((segment) => segment === requested);
  if (
    candidate &&
    isSegmentReachable(candidate, workflow) &&
    resolveWizardSegment(candidate, workflow) === candidate
  ) {
    return candidate;
  }
  return stageEntrySegment(stage, workflow);
}

export const DATASET_PHASES = ["compose", "instructions", "generating", "review"] as const;

export type DatasetPhase = (typeof DATASET_PHASES)[number];

/**
 * Which Dataset phase the data says the LoRA is in (data-model.md "Dataset phase"). An
 * uploaded dataset has no plan, so it is always in review.
 */
export function derivePhase({
  sourceMode,
  plan,
  itemSummary,
  generating,
}: {
  sourceMode: SourceMode | null;
  plan: Plan | null;
  itemSummary: ItemSummary;
  generating: boolean;
}): DatasetPhase {
  if (sourceMode === "upload_dataset") return "review";
  if (generating) return "generating";
  if (itemSummary.total > 0) return "review";
  if (plan?.slots.some((slot) => !slot.skipped && slot.instruction.trim().length > 0)) {
    return "instructions";
  }
  return "compose";
}

export type StageSummaryInput = StageProgress & {
  family: WorkflowFamily | null;
  references: readonly unknown[];
  plan: Plan | null;
  itemSummary: ItemSummary;
};

/**
 * The rail's one-line status for a stage (FR-002), drawn only from what the workflow
 * detail already holds. Where it does not know (training, publishing), it says how far
 * the LoRA has got rather than inventing a figure.
 */
export function stageSummary(stage: StudioStage, workflow: StageSummaryInput): string {
  const status = stageStatus(stage, workflow);
  if (status === "locked") return t("studio.status_not_started");

  if (stage === "subject") {
    const family = workflow.family ? workflowFamilyLabel(workflow.family) : null;
    const source =
      workflow.sourceMode === "upload_dataset"
        ? tCount("studio.status_images", workflow.itemSummary.total)
        : tCount("studio.status_references", workflow.references.length);
    return family ? t("studio.status_pair", { first: source, second: family }) : source;
  }

  if (stage === "dataset") {
    const { total, captioned } = workflow.itemSummary;
    if (total > 0 && captioned === total) return tCount("studio.status_captioned", total);
    if (total > 0) return tCount("studio.status_images", total);
    const planned = workflow.plan?.slots.filter((slot) => !slot.skipped).length ?? 0;
    return planned > 0 ? tCount("studio.status_planned", planned) : t("studio.status_in_progress");
  }

  if (stage === "publish" && status === "done") {
    const sites = (workflow.publishedOn ?? []).map(
      (destination) => DESTINATION_SITES[destination as keyof typeof DESTINATION_SITES] ?? destination,
    );
    return t("studio.status_live", { sites: formatList(sites) });
  }

  return status === "done" ? t("studio.status_done") : t("studio.status_in_progress");
}
