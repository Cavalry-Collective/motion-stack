import { Badge } from "@/components/atoms/Badge";
import { Button } from "@/components/atoms/Button";
import { CheckRow } from "@/components/molecules/CheckRow";
import { t, tCount } from "@/i18n";

import type { RampUp } from "./dataset-stage-model";
import { RampUpLine } from "./GenerationPhase";

/**
 * The Review bar (design/studio-redesign.html): the image count, failures with one way
 * to retry them all, captions on demand, and the redo for every caption (FR-013, FR-014).
 * Captions write themselves; "Write N captions" is the retry after a failed run, and
 * "Rewrite captions" redoes them all. A caption run shows its progress here only, so the
 * rest of the screen stays usable. Images being redone report their ramp-up below.
 */
export function ReviewPhase({
  count,
  rampUp,
  failedCount,
  missingCaptions,
  captionProgress,
  showCaptions,
  disabled,
  retrying,
  onRetryFailed,
  onShowCaptions,
  onWriteCaptions,
  onRewriteCaptions,
}: {
  count: number;
  rampUp: RampUp;
  failedCount: number;
  /** Finished images with no caption yet. */
  missingCaptions: number;
  /** Set while captions are being written. */
  captionProgress: { done: number; total: number } | null;
  showCaptions: boolean;
  disabled: boolean;
  retrying: boolean;
  onRetryFailed: () => void;
  onShowCaptions: (show: boolean) => void;
  onWriteCaptions: () => void;
  onRewriteCaptions: () => void;
}) {
  const writeMissing = missingCaptions > 0 && !captionProgress;
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-200">
        <span className="tabular-nums">
          {tCount("dataset.image_count", count)}
        </span>
        {captionProgress ? (
          <span role="status" className="text-muted-foreground tabular-nums">
            {t("dataset.caption_progress", captionProgress)}
          </span>
        ) : null}
        <span className="ml-auto flex flex-wrap items-center gap-3">
          {failedCount > 0 ? (
            <>
              <Badge intent="bad">
                {t("dataset.failed_count", { count: failedCount })}
              </Badge>
              <Button
                size="sm"
                data-blocker="retry-failed"
                busy={retrying}
                disabled={disabled && !retrying}
                onClick={onRetryFailed}
              >
                {t("dataset.retry_failed")}
              </Button>
            </>
          ) : null}
          <CheckRow
            label={t("dataset.show_captions")}
            checked={showCaptions}
            onChange={(event) => onShowCaptions(event.target.checked)}
          />
          <Button
            size="sm"
            data-blocker={writeMissing ? "write-captions" : undefined}
            disabled={disabled || Boolean(captionProgress) || count === 0}
            onClick={writeMissing ? onWriteCaptions : onRewriteCaptions}
          >
            {writeMissing
              ? tCount("dataset.write_captions", missingCaptions)
              : t("dataset.rewrite_captions")}
          </Button>
        </span>
      </div>
      <RampUpLine rampUp={rampUp} />
    </div>
  );
}
