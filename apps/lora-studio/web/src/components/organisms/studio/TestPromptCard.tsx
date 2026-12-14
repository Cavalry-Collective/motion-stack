import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { SectionHead } from "@/components/molecules/SectionHead";
import { t } from "@/i18n";
import { updateWorkflow } from "@/services/workflows";
import type { Workflow, WorkflowDetail } from "@/services/workflows";

import type { SaveState } from "../wizard/WizardShell";
import { PromptBox } from "./PromptBox";

/** How long typing pauses before the prompt is saved. */
const SAVE_DELAY_MS = 800;

/**
 * The prompt the post-training test renders at three weights once training finishes.
 * Empty means the dataset's first caption, shown as the placeholder; Reset goes back to it.
 * It is the same box as Review's, so a prompt reads the same before and after training.
 */
export function TestPromptCard({
  workflow,
  applyWorkflow,
  setSaveState,
}: {
  workflow: WorkflowDetail;
  applyWorkflow: (updated: Workflow) => void;
  setSaveState: (state: SaveState) => void;
}) {
  const [draft, setDraft] = useState(workflow.testPrompt ?? "");
  const saved = useRef(workflow.testPrompt ?? "");

  useEffect(() => {
    if (draft.trim() === saved.current.trim()) return;
    const timer = setTimeout(() => {
      const text = draft.trim();
      saved.current = text;
      setSaveState("saving");
      updateWorkflow(workflow.id, { test_prompt: text || null })
        .then((updated) => {
          applyWorkflow(updated);
          setSaveState("saved");
        })
        .catch(() => setSaveState("error"));
    }, SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [draft, workflow.id, applyWorkflow, setSaveState]);

  return (
    <Card className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <SectionHead as="h2" title={t("train.test_title")} />
      <PromptBox
        workflowId={workflow.id}
        triggerWord={workflow.triggerWord}
        label={t("test.image_prompt")}
        value={draft}
        onChange={setDraft}
        placeholder={workflow.testPromptDefault ?? undefined}
        headerAction={
          draft ? (
            <Button size="inline" variant="link" onClick={() => setDraft("")}>
              {t("train.test_reset")}
            </Button>
          ) : null
        }
      />
    </Card>
  );
}
