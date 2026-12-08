import { useMatches, useParams, useSearchParams } from "react-router";

import { DatasetStage } from "@/components/organisms/studio/DatasetStage";
import { PublishStage } from "@/components/organisms/studio/PublishStage";
import { ReviewStage } from "@/components/organisms/studio/ReviewStage";
import { StudioShell } from "@/components/organisms/studio/StudioShell";
import { SubjectStage } from "@/components/organisms/studio/SubjectStage";
import { TrainStage } from "@/components/organisms/studio/TrainStage";
import { STUDIO_STEP_PARAM } from "@/lib/routes";
import type { StudioStage } from "@/lib/routes";

export type StudioRouteHandle = { stage: StudioStage };

/**
 * `/w/:id/<stage>` — one screen per stage. Which stage comes
 * off the matched route's `handle`, declared beside its path in src/router.tsx. The shell
 * and each stage are keyed on the LoRA, so moving to another LoRA starts the screen
 * afresh, from that LoRA's stored copy when there is one.
 */
export function StudioStagePage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const stage = useStudioStage();

  return (
    <StudioShell key={id} workflowId={id ?? ""} stage={stage} requestedStep={searchParams.get(STUDIO_STEP_PARAM)}>
      {({ workflow, refresh, applyWorkflow, setSaveState }) => {
        switch (stage) {
          case "subject":
            return (
              <SubjectStage key={workflow.id} workflow={workflow} refresh={refresh} applyWorkflow={applyWorkflow} setSaveState={setSaveState} />
            );
          case "dataset":
            return (
              <DatasetStage key={workflow.id} workflow={workflow} refresh={refresh} applyWorkflow={applyWorkflow} setSaveState={setSaveState} />
            );
          case "train":
            return (
              <TrainStage key={workflow.id} workflow={workflow} refresh={refresh} applyWorkflow={applyWorkflow} setSaveState={setSaveState} />
            );
          case "test":
            return <ReviewStage key={workflow.id} workflow={workflow} applyWorkflow={applyWorkflow} />;
          case "publish":
            return <PublishStage key={workflow.id} workflow={workflow} refresh={refresh} setSaveState={setSaveState} />;
        }
      }}
    </StudioShell>
  );
}

function useStudioStage(): StudioStage {
  const matches = useMatches();
  for (let index = matches.length - 1; index >= 0; index -= 1) {
    const handle = matches[index].handle as Partial<StudioRouteHandle> | undefined;
    if (handle?.stage) return handle.stage;
  }
  // Not reachable by a user: a studio route was registered without its handle.
  throw new Error("studio route is missing its `handle.stage`");
}
