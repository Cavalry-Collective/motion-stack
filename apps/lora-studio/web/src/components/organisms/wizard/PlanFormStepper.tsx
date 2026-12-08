import { StepDot } from "@/components/atoms/StepDot";
import { t } from "@/i18n";
import { cn } from "@/lib/cn";
import { Link } from "@/lib/navigation";

export type PlanFormStepId = "select" | "values" | "composition" | "instructions" | "images";

export type PlanFormStep = { id: PlanFormStepId; label: string };

export const PLAN_FORM_STEP_ORDER: PlanFormStepId[] = [
  "select",
  "values",
  "instructions",
  "images",
];

export function planFormStepIndex(id: PlanFormStepId): number {
  return PLAN_FORM_STEP_ORDER.indexOf(id);
}

/** The composition flow's three (specs/009-plan-composition): Composition · Instructions · Images. */
export function compositionSteps(): PlanFormStep[] {
  return [
    { id: "composition", label: t("composition.step_composition") },
    { id: "instructions", label: t("composition.step_instructions") },
    { id: "images", label: t("composition.step_images") },
  ];
}

function axisSteps(): PlanFormStep[] {
  return [
    { id: "select", label: t("plan.form_step_select") },
    { id: "values", label: t("plan.form_step_values") },
    { id: "instructions", label: t("plan.form_step_instructions") },
    { id: "images", label: t("plan.form_step_images") },
  ];
}

/**
 * Horizontal mini-stepper for Generate dataset. The axis flow walks
 * 1 Select axes · 2 Edit values · 3 Instructions · 4 Review (images); the composition
 * flow passes its own three (`compositionSteps`).
 *
 * Visited steps (up through `reached`) show a check and stay clickable on every
 * mini-step — not only when the current step is Review.
 *
 * Every visited step is a link, never a button: a finished step renders inside the
 * shell's `<fieldset disabled>` (WizardShell `LockedStep`), which reaches every button
 * beneath it however deeply nested. Read-only is about editing, not about walking back
 * through the steps — and an `<a>` is what the lock deliberately leaves alone.
 */
export function PlanFormStepper({
  current,
  hrefFor,
  reached,
  steps = axisSteps(),
}: {
  current: PlanFormStepId;
  /** The mini-steps this screen walks; the axis flow's four unless a board passes its own. */
  steps?: PlanFormStep[];
  /** Where a visited step goes. Returning null leaves that step inert. */
  hrefFor?: (step: PlanFormStepId) => string | null;
  /**
   * Furthest step the user has reached. Defaults to `current`. Steps at or before
   * this (except the active one) render as completed and are open for navigation.
   */
  reached?: PlanFormStepId;
}) {
  const indexOf = (id: PlanFormStepId) => steps.findIndex((step) => step.id === id);
  const currentIndex = indexOf(current);
  const reachedIndex = Math.max(currentIndex, reached ? indexOf(reached) : currentIndex);

  return (
    <nav aria-label={t("plan.form_stepper_aria")} className="flex max-w-full justify-start overflow-x-auto sm:justify-center">
      <ol className="m-0 flex min-w-max list-none items-center gap-0 p-0">
        {steps.map((step, index) => {
          const active = index === currentIndex;
          // Completed = visited (at or before furthest reached) and not the current step.
          const done = index <= reachedIndex && !active;
          const href = !active && index <= reachedIndex ? (hrefFor?.(step.id) ?? null) : null;
          const connectorFilled = index <= reachedIndex;
          const body = (
            <>
              <StepDot
                size="md"
                position={index + 1}
                state={active ? "active" : done ? "done" : "upcoming"}
              />
              <span className="hidden sm:inline">{step.label}</span>
            </>
          );

          return (
            <li key={step.id} className="flex items-center">
              {index > 0 ? (
                <span
                  className={cn(
                    "mx-2 h-(--border-2) w-(--icon-size-lg) sm:w-(--control-height)",
                    connectorFilled ? "bg-primary" : "bg-border",
                  )}
                  aria-hidden
                />
              ) : null}
              {href ? (
                // `replace`: walking the mini-steps is a view change, not a place the
                // back button should have to unwind one step at a time.
                <Link
                  href={href}
                  replace
                  className={cn(
                    "flex cursor-pointer items-center gap-2 rounded-round px-3 py-2 text-300 font-medium no-underline",
                    "text-foreground transition-colors duration-fast ease-standard hover:bg-muted active:bg-muted",
                  )}
                >
                  {body}
                </Link>
              ) : (
                <span
                  className={cn(
                    "flex items-center gap-2 rounded-round px-3 py-2 text-300 font-medium",
                    active && "text-foreground",
                    done && "text-foreground",
                    !active && !done && "text-muted-foreground",
                  )}
                  aria-current={active ? "step" : undefined}
                >
                  {body}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
