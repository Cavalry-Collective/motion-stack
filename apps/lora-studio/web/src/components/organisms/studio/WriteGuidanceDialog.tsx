import { useState } from "react";

import { Button } from "@/components/atoms/Button";
import { Textarea } from "@/components/atoms/Textarea";
import { Dialog, DialogClose } from "@/components/molecules/Dialog";
import type { DialogProps } from "@/components/molecules/Dialog";
import { CheckRow } from "@/components/molecules/CheckRow";
import { Field } from "@/components/molecules/Field";
import { t, tCount } from "@/i18n";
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
 * Rewrite shot prompts… (the shot prompts bar): the only way to rewrite every prompt at
 * once. The owner's own words, when given, steer every prompt the planner writes; an
 * empty box rewrites without them. When the creator has edited prompts, a tick box
 * decides whether those are rewritten too. Mount it only while open, so each opening
 * starts from the last guidance used.
 */
export function WriteGuidanceDialog({
  workflowId,
  editedCount,
  onClose,
  onWrite,
  returnFocusTo,
}: {
  workflowId: string;
  /** Prompts the creator changed by hand; they are kept unless the box is ticked. */
  editedCount: number;
  onClose: () => void;
  onWrite: (request: { guidance: string | undefined; replaceEdited: boolean }) => void;
  returnFocusTo: DialogProps["returnFocusTo"];
}) {
  const [guidance, setGuidance] = useState(() => lastGuidance(workflowId));
  const [replaceEdited, setReplaceEdited] = useState(false);
  const trimmed = guidance.trim();

  function write() {
    rememberGuidance(workflowId, trimmed);
    onWrite({ guidance: trimmed || undefined, replaceEdited });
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
            {t("dataset.rewrite_prompts_submit")}
          </Button>
        </>
      }
    >
      <div className="grid gap-3">
        <Field label={t("dataset.guidance_label")} count={guidance.length} max={PLAN_GUIDANCE_MAX_LENGTH}>
          <Textarea
            value={guidance}
            maxLength={PLAN_GUIDANCE_MAX_LENGTH}
            rows={4}
            onChange={(event) => setGuidance(event.target.value)}
          />
        </Field>
        {editedCount > 0 ? (
          <CheckRow
            label={tCount("dataset.replace_edited", editedCount)}
            checked={replaceEdited}
            onChange={(event) => setReplaceEdited(event.target.checked)}
          />
        ) : null}
      </div>
    </Dialog>
  );
}
