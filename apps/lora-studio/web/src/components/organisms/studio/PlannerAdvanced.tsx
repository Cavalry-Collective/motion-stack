import type { ReactNode } from "react";
import { useState } from "react";

import { Button } from "@/components/atoms/Button";
import { Inset } from "@/components/atoms/Inset";
import { Textarea } from "@/components/atoms/Textarea";
import { Field } from "@/components/molecules/Field";
import { t } from "@/i18n";
import { Link } from "@/lib/navigation";
import { routes } from "@/lib/routes";

/**
 * Advanced (design/studio-redesign.html `advancedPanel`): this LoRA's own copy of
 * the planner instructions. The type's default in Settings is never changed from here;
 * Reset to default drops the copy and the LoRA follows the default again.
 */
export function PlannerAdvanced({
  plannerPrompt,
  plannerPromptDefault,
  typeLabel,
  disabled,
  onSave,
  effort,
}: {
  plannerPrompt: string | null;
  plannerPromptDefault: string | null;
  typeLabel: string;
  disabled: boolean;
  onSave: (text: string | null) => void;
  /** How large a set to plan, where the plan offers a choice. */
  effort?: ReactNode;
}) {
  const [draft, setDraft] = useState(plannerPrompt ?? plannerPromptDefault ?? "");
  const [savedFrom, setSavedFrom] = useState(plannerPrompt);
  // A save or reset elsewhere replaces what is in the field.
  if (plannerPrompt !== savedFrom) {
    setSavedFrom(plannerPrompt);
    setDraft(plannerPrompt ?? plannerPromptDefault ?? "");
  }
  const custom = plannerPrompt !== null;
  const unchanged = draft.trim() === (plannerPrompt ?? plannerPromptDefault ?? "").trim();

  return (
    <Inset className="grid gap-2">
      {effort}
      <Field
        label={t("dataset.planner_label")}
        help={custom ? t("dataset.planner_custom") : t("dataset.planner_default", { type: typeLabel })}
      >
        <Textarea rows={6} value={draft} disabled={disabled} onChange={(event) => setDraft(event.target.value)} />
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={disabled || unchanged || !draft.trim()} onClick={() => onSave(draft.trim())}>
          {t("dataset.planner_use")}
        </Button>
        {custom ? (
          <Button variant="ghost" size="sm" disabled={disabled} onClick={() => onSave(null)}>
            {t("dataset.planner_reset")}
          </Button>
        ) : null}
        <Link href={routes.settings("generate")} className="ml-auto text-caption">
          {t("dataset.planner_edit_default", { type: typeLabel })}
        </Link>
      </div>
    </Inset>
  );
}
