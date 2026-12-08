import { StepDot } from "@/components/atoms/StepDot";
import { t } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { Link } from "@/lib/navigation";
import { routes } from "@/lib/routes";
import type { WizardSegment } from "@/lib/routes";
import { cn } from "@/lib/cn";
import type { SourceMode } from "@/services/workflows";

import { segmentStatus, subStepLabel, subStepsFor, tabLabel } from "./wizard-model";
import type { WizardProgress, WizardTab } from "./wizard-model";

const ARIA_LABEL_KEY: Record<WizardTab, MessageKey> = {
  start: "wizard.substepper_aria_start",
  dataset: "wizard.substepper_aria_dataset",
  train: "wizard.substepper_aria_train",
  preview: "wizard.substepper_aria_preview",
  deliver: "wizard.substepper_aria_deliver",
};

/**
 * The vertical sub-step rail (design/app.css `.substepper`) a Dataset/Train tab
 * breaks into.
 *
 * State comes from the workflow's progress, never from which sub-step is on screen:
 * walking back into a finished step has to leave its tick alone, and a step the
 * workflow has not reached must not be openable at all. A locked step is plain text
 * rather than a link — there is nothing to click, so there is no click to explain.
 */
export function WizardSubStepper({
  workflowId,
  tab,
  segment,
  sourceMode,
  progress,
}: {
  /** Null before the workflow exists (`/w/new/start`) — then no step is a link. */
  workflowId: string | null;
  tab: WizardTab;
  segment: WizardSegment;
  sourceMode: SourceMode | null;
  progress: WizardProgress;
}) {
  const steps = subStepsFor(tab, sourceMode);
  // Image review is step 4 of Generate dataset — the rail lists plan, not review.
  const railSegment = segment === "review" ? "plan" : segment;

  // No sticky offset: on desktop the shell pins the rail outside the board's scroller,
  // and below `lg` the rail stacks above the board and scrolls with it.
  return (
    <nav aria-label={t(ARIA_LABEL_KEY[tab])}>
      <p className="mb-2 font-mono text-caption tracking-caps text-muted-foreground uppercase">
        {tabLabel(tab)}
      </p>
      {/* The connector runs through the dots' centres — half a dot in from the left. */}
      <div className="relative grid lg:before:absolute lg:before:top-3 lg:before:bottom-3 lg:before:left-[calc(var(--spacing-4)/2)] lg:before:w-(--border-2) lg:before:bg-border lg:before:content-['']">
        {steps.map((step, index) => {
          const status = segmentStatus(step, progress);
          const done = status === "done";
          const locked = status === "locked";
          const viewing = step === railSegment;

          // StepDot "sm" is size-4 — 24px on this project's scale (--spacing-4), the
          // dot size design/app.css `.substepper` draws, NOT Tailwind's default 4=16px.
          const dot = (
            <StepDot
              size="sm"
              position={index + 1}
              state={done ? "done" : viewing ? "active" : locked ? "locked" : "upcoming"}
            />
          );

          const label = subStepLabel(step);
          const row = "relative flex items-center gap-2 py-2 text-200 font-medium";

          if (locked || !workflowId) {
            return (
              <span
                key={step}
                aria-disabled={locked || undefined}
                aria-current={viewing ? "step" : undefined}
                className={cn(row, locked && "text-foreground-disabled")}
              >
                {dot}
                {label}
                {locked ? <span className="sr-only">{t("wizard.step_locked")}</span> : null}
              </span>
            );
          }

          // A finished Generate dataset opens on what it produced — the image review —
          // rather than dropping the user back on the Instructions form they already
          // ran (review round 3). While it is still the current step, the form leads.
          const target = step === "plan" && done ? "review" : step;

          return (
            <Link
              key={step}
              href={routes.wizardStep(workflowId, target)}
              aria-current={viewing ? "step" : undefined}
              className={cn(row, "text-muted-foreground no-underline hover:text-foreground", "text-foreground")}
            >
              {dot}
              {label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
