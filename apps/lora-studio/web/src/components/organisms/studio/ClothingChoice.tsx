import { useState } from "react";

import { Input } from "@/components/atoms/Input";
import { Label } from "@/components/atoms/Label";
import { Field } from "@/components/molecules/Field";
import { SegmentedControl } from "@/components/molecules/SegmentedControl";
import { t } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { CLOTHING_MODES } from "@/services/workflows";
import type { ClothingMode, UpdateWorkflowInput, WorkflowDetail } from "@/services/workflows";

export const CLOTHING_LABEL_KEY: Record<ClothingMode, MessageKey> = {
  plain_fitted: "clothing.plain_fitted",
  keep: "clothing.keep",
  custom: "clothing.custom",
};

/**
 * What a character's training images wear. The photos' own clothing is the default. Custom
 * saves only once it has words, because the planner needs something to dress the subject in.
 */
export function ClothingChoice({
  workflow,
  locked,
  save,
}: {
  workflow: WorkflowDetail;
  /** Images exist, and they keep what they wear. */
  locked: boolean;
  save: (patch: UpdateWorkflowInput) => Promise<boolean>;
}) {
  const [mode, setMode] = useState<ClothingMode>(workflow.clothingMode);
  const [description, setDescription] = useState(workflow.clothingDescription ?? "");
  const [missing, setMissing] = useState(false);

  async function chooseMode(next: ClothingMode) {
    const previous = mode;
    setMode(next);
    setMissing(false);
    if (next === "custom" && !description.trim()) return;
    const patch: UpdateWorkflowInput = { clothing_mode: next };
    if (next === "custom") patch.clothing_description = description.trim();
    if (!(await save(patch))) setMode(previous);
  }

  function saveDescription() {
    const trimmed = description.trim();
    if (!trimmed) {
      setMissing(true);
      return;
    }
    if (workflow.clothingMode === "custom" && trimmed === workflow.clothingDescription) return;
    void save({ clothing_mode: "custom", clothing_description: trimmed });
  }

  return (
    <div className="grid justify-items-start gap-2">
      <Label asChild>
        <span>{t("clothing.label")}</span>
      </Label>
      <SegmentedControl
        label={t("clothing.label")}
        fill
        options={CLOTHING_MODES.map((candidate) => ({ value: candidate, label: t(CLOTHING_LABEL_KEY[candidate]) }))}
        value={mode}
        disabled={locked}
        onValueChange={(next) => void chooseMode(next)}
      />
      {mode === "custom" ? (
        <Field
          label={t("clothing.description_label")}
          labelHidden
          error={missing ? t("clothing.description_missing") : undefined}
          className="w-full max-w-[36rem]"
        >
          <Input
            value={description}
            disabled={locked}
            maxLength={300}
            placeholder={t("clothing.description_placeholder")}
            invalid={missing}
            onChange={(event) => {
              setDescription(event.target.value);
              if (missing && event.target.value.trim()) setMissing(false);
            }}
            onBlur={saveDescription}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
          />
        </Field>
      ) : null}
    </div>
  );
}
