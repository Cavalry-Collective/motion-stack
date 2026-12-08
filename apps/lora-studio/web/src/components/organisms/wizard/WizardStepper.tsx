import { t } from "@/i18n";
import { Link } from "@/lib/navigation";
import { routes } from "@/lib/routes";
import type { WizardSegment } from "@/lib/routes";
import { cn } from "@/lib/cn";

import {
  WIZARD_TABS,
  subStepLabel,
  tabEntrySegment,
  tabForSegment,
  tabIndex,
  tabLabel,
  tabStatus,
} from "./wizard-model";
import type { WizardProgress } from "./wizard-model";

/**
 * The five-tab wizard rail (design/app.css `.stepper`) plus its mobile "Step N of 5"
 * line.
 *
 * Tab state follows the workflow's progress, not the tab being viewed: a tab keeps its
 * ✓ when you walk back into it, and a tab the workflow has not reached is inert — you
 * cannot jump to Preview before there is anything to preview.
 */
export function WizardStepper({
  workflowId,
  segment,
  progress,
}: {
  /** Null before the workflow exists (`/w/new/start`) — then no tab is a link. */
  workflowId: string | null;
  segment: WizardSegment;
  progress: WizardProgress;
}) {
  const viewedIndex = tabIndex(segment);
  const viewedTab = tabForSegment(segment);
  const total = WIZARD_TABS.length;

  // A tab whose only sub-step is itself would read "Start — Start" on the compact line.
  const sub = subStepLabel(segment);
  const compact =
    sub === tabLabel(viewedTab)
      ? t("wizard.compact_single", { step: viewedIndex, total, tab: tabLabel(viewedTab) })
      : t("wizard.compact_sub", { step: viewedIndex, total, tab: tabLabel(viewedTab), sub });

  return (
    <>
      <nav aria-label={t("wizard.stepper_aria")} className="hidden gap-1 overflow-x-auto sm:flex">
        {WIZARD_TABS.map((tab, index) => {
          const position = index + 1;
          const status = tabStatus(tab, progress);
          const done = status === "done";
          const locked = status === "locked";
          const viewing = position === viewedIndex;

          const shell = cn(
            "grid min-w-[calc(var(--spacing-6)*2)] flex-1 gap-1 border-b-2 px-2 py-2 pb-3 text-200 leading-tight",
            done && "border-success text-foreground",
            viewing && "border-primary bg-primary-subtle text-foreground",
            !done && !viewing && "border-border text-muted-foreground",
          );
          const numeral = cn(
            "font-mono text-caption text-foreground-disabled",
            done && "text-success",
            viewing && "text-primary",
          );

          const body = (
            <>
              <span className={numeral}>
                {done ? "✓ " : ""}
                {String(position).padStart(2, "0")}
              </span>
              <span className="font-medium">{tabLabel(tab)}</span>
            </>
          );

          if (locked || !workflowId) {
            return (
              <span
                key={tab}
                aria-disabled={locked || undefined}
                aria-current={viewing ? "step" : undefined}
                className={cn(shell, locked && "text-foreground-disabled")}
              >
                {body}
                {locked ? <span className="sr-only">{t("wizard.step_locked")}</span> : null}
              </span>
            );
          }

          return (
            <Link
              key={tab}
              href={routes.wizardStep(workflowId, tabEntrySegment(tab, progress))}
              aria-current={viewing ? "step" : undefined}
              className={cn(shell, "no-underline hover:bg-muted hover:text-foreground", viewing && "hover:bg-primary-subtle")}
            >
              {body}
            </Link>
          );
        })}
      </nav>
      <p className="pb-3 text-200 font-medium sm:hidden">{compact}</p>
    </>
  );
}
