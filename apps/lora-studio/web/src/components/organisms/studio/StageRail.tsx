import { useEffect, useRef } from "react";

import { ArrowLeft } from "lucide-react";

import { StepDot } from "@/components/atoms/StepDot";
import { t } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { cn } from "@/lib/cn";
import { Link } from "@/lib/navigation";
import { STUDIO_STAGES, routes } from "@/lib/routes";
import type { StudioStage } from "@/lib/routes";

import { STACK_PIECE_COUNT, StackMark } from "../chrome/StackMark";
import { isStageReachable, stageStatus, stagesDone, stageSummary } from "./stage-model";
import type { StageSummaryInput } from "./stage-model";

const STAGE_LABEL_KEY: Record<StudioStage, MessageKey> = {
  subject: "studio.stage_subject",
  dataset: "studio.stage_dataset",
  train: "studio.stage_train",
  publish: "studio.stage_publish",
};

export function stageLabel(stage: StudioStage): string {
  return t(STAGE_LABEL_KEY[stage]);
}

/**
 * The studio's only stage navigation (FR-002, design/studio-redesign.html `.rail`): the
 * four stages with a one-line live status each. A stage the LoRA has not reached is
 * shown but not linked. Below `lg` it lays out as a horizontal strip and drops the
 * status lines, which the stage screen itself repeats.
 *
 * While the LoRA is still loading (`workflow` null) the stage names, which come from
 * the route, still draw; only the statuses and links wait.
 */
export function StageRail({
  workflowId,
  current,
  workflow,
}: {
  /** Null on the new-LoRA screen, where nothing exists to link to yet. */
  workflowId: string | null;
  current: StudioStage;
  workflow: StageSummaryInput | null;
}) {
  // On a phone the rail is a strip narrower than its four stages. Scroll only as far as
  // brings the current stage into view: centring it would push "Your LoRAs", the only
  // way back on a phone, off the left edge even when every stage already fits.
  const currentRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    currentRef.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [current]);

  return (
    <nav
      aria-label={t("studio.stages_label")}
      className="flex items-center gap-2 overflow-x-auto px-(--gutter-screen) py-2 lg:h-full lg:flex-col lg:items-stretch lg:overflow-visible lg:px-3 lg:py-4"
    >
      <Link
        href={routes.workflows()}
        className="inline-flex shrink-0 items-center gap-2 rounded-2 px-2 py-1 text-200 whitespace-nowrap text-muted-foreground no-underline hover:bg-accent hover:text-foreground"
      >
        <ArrowLeft aria-hidden className="size-(--icon-size-sm)" />
        {t("studio.back_home")}
      </Link>
      <ol className="m-0 flex list-none gap-1 p-0 lg:mt-2 lg:grid">
        {STUDIO_STAGES.map((stage, index) => {
          const status = workflow ? stageStatus(stage, workflow) : "locked";
          const reachable = workflow && workflowId ? isStageReachable(stage, workflow) : false;
          const isCurrent = stage === current;
          const body = (
            <>
              {/* Decorative here: the list gives the position and the label says the state,
                  so "✓" and the number would only be read out as noise. */}
              <span aria-hidden className="contents">
                <StepDot
                  size="md"
                  position={index + 1}
                  state={status === "done" ? "done" : isCurrent ? "active" : reachable ? "upcoming" : "locked"}
                />
              </span>
              <span className="grid min-w-0">
                <span className="text-200 font-medium whitespace-nowrap">
                  {stageLabel(stage)}
                  {/* The dot says done or not reached by colour alone; this says it aloud. */}
                  {status === "done" ? <span className="sr-only">{t("studio.stage_done_sr")}</span> : null}
                  {!reachable && !isCurrent ? <span className="sr-only">{t("studio.stage_locked_sr")}</span> : null}
                </span>
                {workflow ? (
                  <span className="truncate text-caption text-muted-foreground max-lg:hidden">
                    {stageSummary(stage, workflow)}
                  </span>
                ) : null}
              </span>
            </>
          );
          const rowClass = cn(
            "flex items-center gap-2 rounded-2 px-2 py-2 no-underline",
            // Named so the highlight slides to the next stage on Continue.
            isCurrent ? "bg-accent text-foreground [view-transition-name:stage-current]" : "text-muted-foreground",
          );
          return (
            <li key={stage} ref={isCurrent ? currentRef : undefined} className="shrink-0">
              {reachable && workflowId ? (
                <Link
                  href={routes.studioStage(workflowId, stage)}
                  aria-current={isCurrent ? "step" : undefined}
                  className={cn(rowClass, "hover:bg-accent hover:text-foreground")}
                >
                  {body}
                </Link>
              ) : (
                <span
                  aria-current={isCurrent ? "step" : undefined}
                  className={cn(rowClass, !isCurrent && "text-foreground-disabled")}
                >
                  {body}
                </span>
              )}
            </li>
          );
        })}
      </ol>
      {workflow ? (
        // At `lg` and up only: below that the rail is a strip, and the studio header
        // carries the mark instead, so it is never shown twice.
        <div className="mx-2 mt-4 flex items-center gap-3 border-t border-border pt-4 max-lg:hidden">
          <StackMark set={stagesDone(workflow)} className="size-[calc(var(--spacing-4)*2)] text-foreground" />
          <span className="text-caption text-muted-foreground">
            {t("studio.stages_done", { count: stagesDone(workflow), total: STACK_PIECE_COUNT })}
          </span>
        </div>
      ) : null}
    </nav>
  );
}
