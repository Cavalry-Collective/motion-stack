import type { Ref } from "react";

import { Button } from "@/components/atoms/Button";
import { MenuItem } from "@/components/molecules/MenuPop";
import { SplitButton } from "@/components/molecules/SplitButton";
import type { SplitButtonHandle } from "@/components/molecules/SplitButton";
import { t } from "@/i18n";

/**
 * The Instructions bar (design/studio-redesign.html): how many are written, what they
 * were written for, how many the creator changed, and the ways to ask again. Regenerate
 * all keeps the creator's edits; Reset all is the one that gives them up (FR-011, US2
 * scenario 3). Regenerate all's menu offers the same with guidance, so a second try can
 * keep the steering the first write had. Change composition goes back to Compose while
 * no image exists yet.
 */
export function InstructionsPhase({
  writing,
  regenerating,
  count,
  writtenFor,
  editedCount,
  disabled,
  advancedOpen,
  onChangeComposition,
  onRegenerateAll,
  onRegenerateWithGuidance,
  regenerateRef,
  onResetAll,
  onToggleAdvanced,
}: {
  writing: boolean;
  /** The write in flight came from Regenerate all or its menu, not from Reset all. */
  regenerating: boolean;
  count: number;
  /** The composition choices the instructions were written for, such as "Balanced". */
  writtenFor: string[];
  editedCount: number;
  disabled: boolean;
  advancedOpen: boolean;
  /** Absent once images exist, since Compose is locked then. */
  onChangeComposition?: () => void;
  onRegenerateAll: () => void;
  onRegenerateWithGuidance: () => void;
  /** Lets the guidance dialog put focus back on Regenerate all when it closes. */
  regenerateRef?: Ref<SplitButtonHandle>;
  onResetAll: () => void;
  onToggleAdvanced: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-200">
      {writing ? (
        <span role="status">{t("dataset.writing")}</span>
      ) : (
        <span className="tabular-nums">{[t("dataset.instructions_count", { count }), ...writtenFor].join(" · ")}</span>
      )}
      <span className="ml-auto flex flex-wrap items-center gap-2">
        {onChangeComposition ? (
          <Button variant="ghost" size="sm" disabled={disabled} onClick={onChangeComposition}>
            {t("dataset.change_composition")}
          </Button>
        ) : null}
        {editedCount > 0 ? (
          <>
            <span className="text-caption text-muted-foreground tabular-nums">
              {t("dataset.edited_count", { count: editedCount })}
            </span>
            <Button size="sm" disabled={disabled} onClick={onResetAll}>
              {t("dataset.reset_all")}
            </Button>
          </>
        ) : null}
        <SplitButton
          ref={regenerateRef}
          size="sm"
          busy={regenerating}
          disabled={disabled && !regenerating}
          onClick={onRegenerateAll}
          menuLabel={t("dataset.regenerate_menu")}
          menu={<MenuItem onSelect={onRegenerateWithGuidance}>{t("dataset.regenerate_with_guidance")}</MenuItem>}
        >
          {t("dataset.regenerate_all")}
        </SplitButton>
        <Button variant="ghost" size="sm" aria-expanded={advancedOpen} onClick={onToggleAdvanced}>
          {t("dataset.advanced")}
        </Button>
      </span>
    </div>
  );
}
