import type { Ref } from "react";

import { Button } from "@/components/atoms/Button";
import { t } from "@/i18n";

/**
 * The shot prompts bar (design/studio-redesign.html): how many are written, what they
 * were written for, how many the creator changed, and the one way to ask again.
 * Rewrite shot prompts… always opens the guidance dialog, which also decides whether
 * the creator's edits are kept. Change composition goes back to Compose while no image
 * exists yet.
 */
export function InstructionsPhase({
  writing,
  count,
  withPhoto,
  writtenFor,
  editedCount,
  disabled,
  onChangeComposition,
  onRewrite,
  rewriteRef,
}: {
  writing: boolean;
  count: number;
  /** The unedited reference photo joins the set, so the bar names it beside the count. */
  withPhoto: boolean;
  /** The composition choices the prompts were written for, such as the clothing. */
  writtenFor: string[];
  editedCount: number;
  disabled: boolean;
  /** Absent once images exist, since Compose is locked then. */
  onChangeComposition?: () => void;
  onRewrite: () => void;
  /** Lets the guidance dialog put focus back on Rewrite shot prompts when it closes. */
  rewriteRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-200">
      {writing ? (
        <span role="status">{t("dataset.writing")}</span>
      ) : (
        <span className="tabular-nums">
          {[t(withPhoto ? "dataset.prompts_count_with_photo" : "dataset.prompts_count", { count }), ...writtenFor].join(" · ")}
        </span>
      )}
      <span className="ml-auto flex flex-wrap items-center gap-2">
        {onChangeComposition ? (
          <Button variant="ghost" size="sm" disabled={disabled} onClick={onChangeComposition}>
            {t("dataset.change_composition")}
          </Button>
        ) : null}
        {editedCount > 0 ? (
          <span className="text-caption text-muted-foreground tabular-nums">
            {t("dataset.edited_count", { count: editedCount })}
          </span>
        ) : null}
        <Button ref={rewriteRef} size="sm" disabled={disabled} onClick={onRewrite}>
          {t("dataset.rewrite_prompts")}
        </Button>
      </span>
    </div>
  );
}
