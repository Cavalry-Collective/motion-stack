import { Badge } from "@/components/atoms/Badge";
import { Button } from "@/components/atoms/Button";
import { t, tCount } from "@/i18n";

import type { RampUp } from "./dataset-stage-model";
import { RampUpLine } from "./GenerationPhase";

/**
 * The Review bar (design/studio-redesign.html): the creator's own photo, which trains
 * with the set, and only what needs attention: failures with one way to retry them all,
 * and captions a run could not write. Captions write themselves and are rewritten with
 * their image, so the bar offers no way to edit or redo them. A caption run shows its
 * progress here only, so the rest of the screen stays usable. Images being redone
 * report their ramp-up below.
 */
export function ReviewPhase({
  yourPhoto,
  rampUp,
  failedCount,
  missingCaptions,
  captionProgress,
  disabled,
  retrying,
  onRetryFailed,
  onWriteCaptions,
}: {
  /** The creator's photo, added to the set unedited; null for an uploaded dataset. */
  yourPhoto: { url: string; onOpen: () => void } | null;
  rampUp: RampUp;
  failedCount: number;
  /** Finished images with no caption yet. */
  missingCaptions: number;
  /** Set while captions are being written. */
  captionProgress: { done: number; total: number } | null;
  disabled: boolean;
  retrying: boolean;
  onRetryFailed: () => void;
  onWriteCaptions: () => void;
}) {
  const writeMissing = missingCaptions > 0 && !captionProgress;
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-200">
        {yourPhoto ? (
          <button
            type="button"
            onClick={yourPhoto.onOpen}
            title={t("dataset.reference_note")}
            className="inline-flex cursor-pointer items-center gap-2 rounded-2 border-0 bg-transparent p-0 text-left text-muted-foreground hover:text-foreground"
          >
            <img src={yourPhoto.url} alt="" className="size-(--control-height) rounded-1 border border-border object-cover" />
            <span className="grid leading-tight">
              <span className="text-200 text-foreground">{t("dataset.reference_badge")}</span>
              <span className="text-caption">{t("dataset.reference_note")}</span>
            </span>
          </button>
        ) : null}
        {captionProgress ? (
          <span role="status" className="text-muted-foreground tabular-nums">
            {t("dataset.caption_progress", captionProgress)}
          </span>
        ) : null}
        <span className="ml-auto flex flex-wrap items-center gap-3 empty:hidden">
          {failedCount > 0 ? (
            <>
              <Badge intent="bad">{t("dataset.failed_count", { count: failedCount })}</Badge>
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
          {writeMissing ? (
            <Button size="sm" data-blocker="write-captions" disabled={disabled} onClick={onWriteCaptions}>
              {tCount("dataset.write_captions", missingCaptions)}
            </Button>
          ) : null}
        </span>
      </div>
      <RampUpLine rampUp={rampUp} />
    </div>
  );
}
