import { Button } from "@/components/atoms/Button";
import { t } from "@/i18n";
import type { ConnectionService } from "@/lib/use-connections";

import { ConnectAction } from "./ConnectAction";

const REASON_ID = "dataset-generate-reason";

/**
 * The action row above the gallery before any image exists: one red Generate dataset,
 * which writes the shot prompts first when they are not written.
 * A service the next step needs and does not have takes the red action's place.
 */
export function GenerateActions({
  connect,
  reason,
  disabled,
  generating,
  onGenerate,
}: {
  /** The service Generate dataset cannot run without, when it has no key. */
  connect: ConnectionService | null;
  /** Why Generate dataset cannot run yet, shown beside it. */
  reason: string | null;
  disabled: boolean;
  generating: boolean;
  onGenerate: () => void;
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
      {reason ? (
        <span id={REASON_ID} className="text-caption text-muted-foreground">
          {reason}
        </span>
      ) : null}
    </div>
  );
}
