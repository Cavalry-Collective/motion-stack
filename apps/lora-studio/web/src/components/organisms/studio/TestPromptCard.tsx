import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { SectionHead } from "@/components/molecules/SectionHead";
import { t } from "@/i18n";
import { updateWorkflow } from "@/services/workflows";
import type { Workflow, WorkflowDetail } from "@/services/workflows";

import type { SaveState } from "../wizard/WizardShell";
import { CARD_HEADING, CARD_INTRO, TEXT_LINK } from "./card-text";
import { PromptBox } from "./PromptBox";

/** How long typing pauses before the list is saved. */
const SAVE_DELAY_MS = 800;
/** Four prompts at three weights is the trainer's limit of twelve renders. */
const MAX_PROMPTS = 4;

type Row = { id: number; text: string };

// Row keys only need to be unique on the page.
let lastRowId = 0;
const newRow = (text: string): Row => ({ id: ++lastRowId, text });
/** At least one row, so a LoRA with no default prompt still offers a box to write one in. */
const toRows = (prompts: readonly string[]): Row[] => (prompts.length > 0 ? prompts : [""]).map(newRow);

/**
 * The prompts the post-training test renders at three weights once training finishes. It
 * starts from the defaults, the first caption and one setting the dataset never showed,
 * listed like any other prompt so the creator can edit, remove or add to them. Reset goes
 * back to the defaults. Every version renders the same list, so versions compare.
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
  const defaults = workflow.testPromptsDefault ?? [];
  const [rows, setRows] = useState<Row[]>(() => toRows(workflow.testPrompts ?? defaults));
  const [edited, setEdited] = useState(workflow.testPrompts !== null);
  const saved = useRef(JSON.stringify(workflow.testPrompts ?? defaults));

  const key = JSON.stringify(rows.map((row) => row.text.trim()).filter(Boolean));

  function save(list: string[] | null) {
    setSaveState("saving");
    updateWorkflow(workflow.id, { test_prompts: list })
      .then((updated) => {
        applyWorkflow(updated);
        setSaveState("saved");
      })
      .catch(() => setSaveState("error"));
  }

  useEffect(() => {
    const prompts = JSON.parse(key) as string[];
    // An emptied list is not saved: the test needs at least one prompt.
    if (!edited || prompts.length === 0 || key === saved.current) return;
    const timer = setTimeout(() => {
      saved.current = key;
      setSaveState("saving");
      updateWorkflow(workflow.id, { test_prompts: prompts })
        .then((updated) => {
          applyWorkflow(updated);
          setSaveState("saved");
        })
        .catch(() => setSaveState("error"));
    }, SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [key, edited, workflow.id, applyWorkflow, setSaveState]);

  function change(next: Row[]) {
    setRows(next);
    setEdited(true);
  }

  function reset() {
    setRows(toRows(defaults));
    setEdited(false);
    saved.current = JSON.stringify(defaults);
    save(null);
  }

  return (
    <Card className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <SectionHead
        title={<h2 className={CARD_HEADING}>{t("train.test_title")}</h2>}
        trail={
          edited ? (
            <Button size="inline" variant="link" className={TEXT_LINK} onClick={reset}>
              {t("train.test_reset")}
            </Button>
          ) : null
        }
      />
      <p className={CARD_INTRO}>{t("train.test_explain")}</p>
      <ol className="m-[0px] grid list-none gap-4 p-[0px]">
        {rows.map((row, index) => (
          <li key={row.id}>
            <PromptBox
              workflowId={workflow.id}
              triggerWord={workflow.triggerWord}
              label={t("train.test_prompt_label", { number: index + 1 })}
              rows={2}
              value={row.text}
              onChange={(text) => change(rows.map((each) => (each.id === row.id ? { ...each, text } : each)))}
              headerAction={
                rows.length > 1 ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="max-sm:min-h-(--touch-target-min)"
                    aria-label={t("train.test_remove_label", { number: index + 1 })}
                    onClick={() => change(rows.filter((each) => each.id !== row.id))}
                  >
                    {t("train.test_remove")}
                  </Button>
                ) : null
              }
            />
          </li>
        ))}
      </ol>
      {rows.length < MAX_PROMPTS ? (
        <Button
          className="w-fit max-sm:w-full"
          onClick={() => change([...rows, newRow("")])}
        >
          {t("train.test_add")}
        </Button>
      ) : (
        <p className="m-[0px] text-caption text-muted-foreground">{t("train.test_full")}</p>
      )}
    </Card>
  );
}
