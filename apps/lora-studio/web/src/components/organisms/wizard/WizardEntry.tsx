import { useEffect, useState } from "react";
import { Navigate } from "react-router";

import { ErrorState } from "@/components/molecules/ErrorState";
import { Page } from "@/components/templates/Page";
import { t } from "@/i18n";
import { routes, segmentForWorkflowStep } from "@/lib/routes";
import type { WizardSegment } from "@/lib/routes";
import { ApiError } from "@/services/api-error";
import { getWorkflow } from "@/services/workflows";

import { WizardShellSkeleton } from "./WizardShellSkeleton";

/**
 * The wizard root (`/w/:id`). Opening a workflow resumes it where it stands rather than
 * restarting it at Start — the whole point of a workflow you come back to. `currentStep`
 * is the furthest step reached (workflow.js `furthestStep`), so this lands on the one
 * still to be done.
 *
 * It lives here rather than in the page so the fetch stays out of `src/pages`
 * (apps/lora-studio/web/CLAUDE.md "Layering"). The shell can't do the job: it is mounted under
 * `/w/:id/*`, and this route has no segment yet to mount it with.
 */
export function WizardEntry({ workflowId }: { workflowId: string }) {
  const [segment, setSegment] = useState<WizardSegment | null>(null);
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function resolve() {
      try {
        const workflow = await getWorkflow(workflowId, { signal: controller.signal });
        setSegment(segmentForWorkflowStep(workflow.currentStep));
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError") return;
        setLoadError(
          cause instanceof ApiError
            ? cause
            : new ApiError({ code: "UNKNOWN", message: t("wizard.load_error"), status: 0 }),
        );
      }
    }
    void resolve();
    return () => controller.abort();
  }, [workflowId, reloadToken]);

  if (loadError) {
    return (
      <Page>
        <ErrorState
          title={t("wizard.load_error")}
          correlationId={loadError.correlationId}
          onRetry={() => setReloadToken((token) => token + 1)}
        />
      </Page>
    );
  }

  // `replace`, so Back from the first step leaves the wizard instead of bouncing
  // through this redirect again.
  if (segment) return <Navigate replace to={routes.wizardStep(workflowId, segment)} />;

  // The step is not known yet, so the shell's skeleton stands on Start — the wizard's
  // frame is the same whichever step the workflow resumes on, and drawing it here means
  // the redirect lands inside a screen that is already there rather than replacing a
  // blank one.
  return <WizardShellSkeleton segment="start" />;
}
