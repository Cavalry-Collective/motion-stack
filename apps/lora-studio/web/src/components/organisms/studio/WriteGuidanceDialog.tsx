import { useRef, useState } from "react";

import { Button } from "@/components/atoms/Button";
import { Textarea } from "@/components/atoms/Textarea";
import { Dialog, DialogClose } from "@/components/molecules/Dialog";
import type { DialogProps } from "@/components/molecules/Dialog";
import { Field } from "@/components/molecules/Field";
import { t } from "@/i18n";
import { PLAN_GUIDANCE_MAX_LENGTH } from "@/services/workflows";

/**
 * The last guidance is kept per LoRA for this browser tab only, so a second write can
 * start from it and change a word. Nothing about it is stored on the server.
 */
const storageKey = (workflowId: string) => `dataset-write-guidance:${workflowId}`;

function lastGuidance(workflowId: string): string {
  return sessionStorage.getItem(storageKey(workflowId)) ?? "";
}

function rememberGuidance(workflowId: string, guidance: string) {
  sessionStorage.setItem(storageKey(workflowId), guidance);
}

/**
 * Write with guidance (Dataset header menu) and Regenerate with guidance (Instructions
 * bar menu): the owner's own words that steer every instruction the planner writes.
 * Mount it only while open, so each opening starts from the last guidance used.
 */
export function WriteGuidanceDialog({
  workflowId,
  submitLabel,
  onClose,
  onWrite,
  returnFocusTo,
}: {
  workflowId: string;
  /** The words of the control that opened it: "Write instructions" or "Regenerate all". */
  submitLabel: string;
  onClose: () => void;
  onWrite: (guidance: string) => void;
  returnFocusTo: DialogProps["returnFocusTo"];
}) {
  const [guidance, setGuidance] = useState(() => lastGuidance(workflowId));
  const trimmed = guidance.trim();
  // Set when the creator sends an empty box. The button stays pressable, so the press
  // gets an answer under the box instead of doing nothing.
  const [missing, setMissing] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);

  function write() {
    if (!trimmed) {
      setMissing(true);
      field.current?.focus();
      return false;
    }
    rememberGuidance(workflowId, trimmed);
    onWrite(trimmed);
    return true;
  }

  return (
    <Dialog
      open
      onClose={onClose}
      onSubmit={write}
      returnFocusTo={returnFocusTo}
      title={t("dataset.guidance_title")}
      description={t("dataset.guidance_hint")}
      actions={
        <>
          <DialogClose asChild>
            <Button>{t("dialog.cancel")}</Button>
          </DialogClose>
          <Button type="submit" variant="primary">
            {submitLabel}
          </Button>
        </>
      }
    >
      <Field
        label={t("dataset.guidance_label")}
        count={guidance.length}
        max={PLAN_GUIDANCE_MAX_LENGTH}
        error={missing ? t("dataset.guidance_required") : undefined}
      >
        <Textarea
          ref={field}
          invalid={missing}
          value={guidance}
          maxLength={PLAN_GUIDANCE_MAX_LENGTH}
          rows={4}
          onChange={(event) => {
            setGuidance(event.target.value);
            if (event.target.value.trim()) setMissing(false);
          }}
        />
      </Field>
    </Dialog>
  );
}
