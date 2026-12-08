import { Navigate, useMatches, useParams } from "react-router";

import { stageForSegment } from "@/components/organisms/studio/stage-model";
import { routes } from "@/lib/routes";
import type { WizardSegment } from "@/lib/routes";

export type WizardRouteHandle = { segment: WizardSegment };


/**
 * A wizard step address (`/w/:id/<step>`) from before the studio (specs/010-redesign
 * FR-004). It lands on the step's stage with the step in `?step=`, so old links and
 * every board's `routes.wizardStep` call open the right board. A new LoRA has no id
 * yet and lands on the new-LoRA screen.
 */
export function LegacyStepRedirect() {
  const { id } = useParams<{ id: string }>();
  const segment = useLegacySegment();
  const workflowId = id ?? "";

  if (workflowId === "new") return <Navigate replace to={routes.newLora()} />;
  return <Navigate replace to={routes.studioStage(workflowId, stageForSegment(segment), { step: segment })} />;
}

function useLegacySegment(): WizardSegment {
  const matches = useMatches();
  for (let index = matches.length - 1; index >= 0; index -= 1) {
    const handle = matches[index].handle as Partial<WizardRouteHandle> | undefined;
    if (handle?.segment) return handle.segment;
  }
  throw new Error("wizard route is missing its `handle.segment`");
}
