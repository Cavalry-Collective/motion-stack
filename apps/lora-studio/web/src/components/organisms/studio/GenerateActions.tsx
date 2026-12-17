import { Button } from "@/components/atoms/Button";
import { t } from "@/i18n";
import type { ConnectionService } from "@/lib/use-connections";

import { ConnectAction } from "./ConnectAction";

const REASON_ID = "dataset-generate-reason";

/**
 * The action row above the gallery before any image exists: one red Generate dataset,
 * which writes the shot prompts first when they are not written, and, on Compose, Edit
 * shot prompts first, which writes them and stops so they can be read and changed.
 * A service the next step needs and does not have takes the red action's place.
 */
export function GenerateActions({
  connect,
  estimate,
  reason,
  disabled,
  generating,
  writingToEdit,
  onGenerate,
  onEditFirst,
}: {
  /** The service Generate dataset cannot run without, when it has no key. */
  connect: ConnectionService | null;
  /** What Generate makes and roughly how long it takes, such as "13 images · ~5 min". */
  estimate: string | null;
  /** Why Generate dataset cannot run yet, shown beside it. */
  reason: string | null;
  disabled: boolean;
  generating: boolean;
  writingToEdit: boolean;
  onGenerate: () => void;
  /** Absent once the shot prompts are written. */
  onEditFirst?: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-200">
      {connect ? (
        <ConnectAction service={connect} />
      ) : (
        <Button
          variant="primary"
          busy={generating}
          disabled={generating ? false : disabled || reason !== null}
          aria-describedby={reason ? REASON_ID : undefined}
          onClick={onGenerate}
        >
          {t("dataset.generate_dataset")}
        </Button>
      )}
      {onEditFirst ? (
        // The bar is a recessed surface, where the plain link red falls short of 4.5:1.
        <Button
          variant="link"
          className="text-link-on-muted hover:text-link-on-muted"
          busy={writingToEdit}
          disabled={writingToEdit ? false : disabled}
          onClick={onEditFirst}
        >
          {t("dataset.edit_prompts_first")}
        </Button>
      ) : null}
      {reason ? (
        <span id={REASON_ID} className="text-caption text-muted-foreground">
          {reason}
        </span>
      ) : estimate && !connect ? (
        <span className="text-caption text-muted-foreground tabular-nums">{estimate}</span>
      ) : null}
    </div>
  );
}
