import { ArrowLeft } from "lucide-react";
import { useCallback } from "react";

import { t } from "@/i18n";
import type { StudioStage } from "@/lib/routes";
import { Link, useSearchParams } from "@/lib/navigation";
import { SETTINGS_FROM_PARAM, routes, studioStageFrom } from "@/lib/routes";
import { useResource } from "@/lib/use-resource";
import { getWorkflow } from "@/services/workflows";

import { stageLabel } from "../studio/StageRail";
import { workflowCacheKey } from "../studio/workflow-cache";

/**
 * The way back to the studio page that sent the user here (a Publish page's Connect).
 * Only a studio address is honoured, so the link can never lead off the app.
 */
export function SettingsBackLink() {
  const origin = studioStageFrom(useSearchParams().get(SETTINGS_FROM_PARAM));
  return origin ? <BackToStage workflowId={origin.workflowId} stage={origin.stage} /> : null;
}

/** Named after the LoRA once it has loaded; the stage alone until then. */
function BackToStage({ workflowId, stage }: { workflowId: string; stage: StudioStage }) {
  const loadWorkflow = useCallback((signal: AbortSignal) => getWorkflow(workflowId, { signal }), [workflowId]);
  // The LoRA the studio stored on the way here, so the link is named at once.
  const { data: workflow } = useResource(loadWorkflow, { cacheKey: workflowCacheKey(workflowId) });
  const stageName = stageLabel(stage);

  return (
    <Link
      href={routes.studioStage(workflowId, stage)}
      className="mb-2 inline-flex items-center gap-2 rounded-2 py-1 text-200 text-muted-foreground no-underline hover:text-foreground"
    >
      <ArrowLeft aria-hidden className="size-(--icon-size-sm) flex-none" />
      {workflow
        ? t("settings.back_to_lora", { name: workflow.name, stage: stageName })
        : t("settings.back_to_stage", { stage: stageName })}
    </Link>
  );
}
