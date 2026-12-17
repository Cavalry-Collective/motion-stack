import { useState } from "react";

import { StageRail } from "@/components/organisms/studio/StageRail";
import { RailContext, StudioHeader } from "@/components/organisms/studio/StudioHeader";
import { SubjectStage } from "@/components/organisms/studio/SubjectStage";
import type { SaveState } from "@/components/organisms/wizard/WizardShell";
import { StudioLayout } from "@/components/templates/StudioLayout";
import { t } from "@/i18n";
import { useDocumentTitle } from "@/lib/use-document-title";

/**
 * `/w/new/subject` — a LoRA that does not exist yet. The
 * Subject stage creates it on the first save and moves the address to `/w/:id/subject`.
 */
export function NewLoraPage() {
  const [saveState, setSaveState] = useState<SaveState>("idle");
  useDocumentTitle(`${t("studio.new_lora")} · ${t("app.name")}`);

  // The same context the saved LoRA shows, in the same places (the rail at `lg` and up,
  // a row above the stage below that), so nothing moves when the first save creates it.
  return (
    <StudioLayout
      rail={
        <StageRail
          workflowId={null}
          current="subject"
          workflow={null}
          context={
            <RailContext
              workflow={null}
              checkpoint={null}
              saveState={saveState}
              setSaveState={setSaveState}
              applyWorkflow={() => undefined}
            />
          }
        />
      }
    >
      <StudioHeader
        workflow={null}
        saveState={saveState}
        setSaveState={setSaveState}
        applyWorkflow={() => undefined}
        className="lg:hidden"
      />
      <SubjectStage workflow={null} refresh={async () => undefined} applyWorkflow={() => undefined} setSaveState={setSaveState} />
    </StudioLayout>
  );
}
