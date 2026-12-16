import { Check, X } from "lucide-react";

import { Button } from "@/components/atoms/Button";
import { t } from "@/i18n";

/**
 * The tick and cross beside a name being edited in place. Clicking away keeps the edit
 * open, so a name is only saved when the creator means it: the tick or Enter saves, the
 * cross or Escape puts the old name back.
 *
 * Both buttons skip focus on mouse down, so pressing one does not first blur the field.
 */
export function RenameActions({ onSave, onCancel }: { onSave: () => void; onCancel: () => void }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      <Button
        size="sm"
        variant="secondary"
        aria-label={t("rename.save")}
        title={t("rename.save")}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onSave}
      >
        <Check aria-hidden className="size-(--icon-size-sm)" />
      </Button>
      <Button
        size="sm"
        variant="ghost"
        aria-label={t("rename.cancel")}
        title={t("rename.cancel")}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onCancel}
      >
        <X aria-hidden className="size-(--icon-size-sm)" />
      </Button>
    </span>
  );
}
