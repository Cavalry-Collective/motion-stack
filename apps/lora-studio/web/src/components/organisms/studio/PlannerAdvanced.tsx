import { useState } from "react";
import type { FocusEvent } from "react";

import { Button } from "@/components/atoms/Button";
import { Textarea } from "@/components/atoms/Textarea";
import { Field } from "@/components/molecules/Field";
import { t } from "@/i18n";
import { Link } from "@/lib/navigation";
import { routes } from "@/lib/routes";

/**
 * Advanced (design/studio-redesign.html `advancedPanel`): this LoRA's own copy of
 * the planner instructions. Leaving the box saves it. The type's default in
 * Settings is never changed from here; Reset to default drops the copy.
 */
export function PlannerAdvanced({
  plannerPrompt,
  plannerPromptDefault,
  typeLabel,
  disabled,
  onSave,
}: {
  plannerPrompt: string | null;
  plannerPromptDefault: string | null;
  typeLabel: string;
  disabled: boolean;
  onSave: (text: string | null) => void;
}) {
  const [draft, setDraft] = useState(plannerPrompt ?? plannerPromptDefault ?? "");
  const [savedFrom, setSavedFrom] = useState(plannerPrompt);
  // A save or reset elsewhere replaces what is in the field.
  if (plannerPrompt !== savedFrom) {
    setSavedFrom(plannerPrompt);
    setDraft(plannerPrompt ?? plannerPromptDefault ?? "");
  }
  const custom = plannerPrompt !== null;
  const savedText = plannerPrompt ?? plannerPromptDefault ?? "";

  function leave(event: FocusEvent<HTMLTextAreaElement>) {
    // Reset discards the draft. Saving on the way to that button would put the edit back.
    const next = event.relatedTarget;
    if (next instanceof Element && next.hasAttribute("data-planner-reset")) return;
    const trimmed = draft.trim();
    if (!trimmed) {
      setDraft(savedText);
      return;
    }
    if (trimmed === savedText.trim()) return;
    onSave(trimmed);
  }

  return (
    <div className="grid gap-2">
      <Field
        label={t("dataset.planner_label")}
        help={custom ? t("dataset.planner_custom") : t("dataset.planner_default", { type: typeLabel })}
      >
        <Textarea rows={6} value={draft} disabled={disabled} onChange={(event) => setDraft(event.target.value)} onBlur={leave} />
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        {custom ? (
          <Button variant="ghost" size="sm" disabled={disabled} data-planner-reset="" onClick={() => onSave(null)}>
            {t("dataset.planner_reset")}
          </Button>
        ) : null}
        <Link href={routes.settings("generate")} className="ml-auto text-caption">
          {t("dataset.planner_edit_default", { type: typeLabel })}
        </Link>
      </div>
    </div>
  );
}
