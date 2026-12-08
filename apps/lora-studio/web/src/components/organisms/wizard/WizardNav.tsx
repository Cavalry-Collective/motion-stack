import type { ReactNode } from "react";

import { Button } from "@/components/atoms/Button";
import { t } from "@/i18n";
import { Link } from "@/lib/navigation";
import { routes } from "@/lib/routes";
import type { WizardSegment } from "@/lib/routes";
import type { SourceMode } from "@/services/workflows";

import { wizardPath } from "./wizard-model";

/**
 * A step's Back/Next controls, which live in the page header's trailing group — on the
 * title's row, at the right (review round 3).
 *
 * On a step still to be done these are the board's own controls: Next validates and
 * writes the step advance, so only the board can own it. On a finished step they are
 * replaced by plain links along the workflow's path, because walking back through
 * completed work must not write anything (the workflow only goes forward).
 */
export function WizardNav({
  workflowId,
  segment,
  sourceMode,
  locked,
  children,
}: {
  workflowId: string;
  segment: WizardSegment;
  sourceMode: SourceMode | null;
  locked: boolean;
  children: ReactNode;
}) {
  if (!locked) return <>{children}</>;

  const path = wizardPath(sourceMode);
  const position = path.indexOf(segment);
  const previous = position > 0 ? path[position - 1] : null;
  const next = position >= 0 && position < path.length - 1 ? path[position + 1] : null;

  return (
    <>
      {previous ? (
        <Button asChild>
          <Link href={routes.wizardStep(workflowId, previous)}>{t("wizard.back")}</Link>
        </Button>
      ) : null}
      {next ? (
        <Button variant="primary" asChild>
          <Link href={routes.wizardStep(workflowId, next)}>{t("wizard.next")}</Link>
        </Button>
      ) : null}
    </>
  );
}
