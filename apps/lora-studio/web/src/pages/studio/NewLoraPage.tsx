import { useState } from "react";

import { StageRail } from "@/components/organisms/studio/StageRail";
import { StudioHeader } from "@/components/organisms/studio/StudioHeader";
import { SubjectStage } from "@/components/organisms/studio/SubjectStage";
import type { SaveState } from "@/components/organisms/wizard/WizardShell";
import { StudioLayout } from "@/components/templates/StudioLayout";

/**
 * `/w/new/subject` — a LoRA that does not exist yet (specs/010-redesign T030). The
 * Subject stage creates it on the first save and moves the address to `/w/:id/subject`.
 */
export function NewLoraPage() {
  const [saveState, setSaveState] = useState<SaveState>("idle");

  return (
    <StudioLayout rail={<StageRail workflowId={null} current="subject" workflow={null} />}>
      {/* The same context row the saved LoRA shows, so the form does not move down when
          the first save creates it. */}
      <StudioHeader workflow={null} saveState={saveState} setSaveState={setSaveState} applyWorkflow={() => undefined} />
      <SubjectStage workflow={null} refresh={async () => undefined} applyWorkflow={() => undefined} setSaveState={setSaveState} />
    </StudioLayout>
  );
}
