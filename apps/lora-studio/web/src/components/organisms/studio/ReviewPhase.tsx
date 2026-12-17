import { Badge } from "@/components/atoms/Badge";
import { Button } from "@/components/atoms/Button";
import { t, tCount } from "@/i18n";

import { Banner } from "@/components/molecules/Banner";

import { MIN_TRAINING_IMAGES } from "./dataset-stage-model";
import type { RampUp } from "./dataset-stage-model";
import { RampUpLine } from "./GenerationPhase";

/**
 * The Review bar (design/studio-redesign.html): the creator's own photo, which trains
 * with the set, and only what needs attention: failures with one way to retry them all,
 * and captions a run could not write. Captions write themselves and are rewritten with
 * their image, so the bar offers no way to edit or redo them. A caption run shows its
 * progress here only, so the rest of the screen stays usable. Images being redone
 * report their ramp-up below.
 *
 * Counts appear only for a problem: when the set holds fewer images than were planned,
 * the bar says so. Images the creator stopped are named as stopped, not failed, unless
 * some really failed. What the likeness score under each image means is said once here.
 */
export function ReviewPhase({
  yourPhoto,
  rampUp,
  failedCount,
  stoppedCount,
  likenessShown,
  missingCaptions,
  captionProgress,
  disabled,
  retrying,
  onRetryFailed,
  onWriteCaptions,
  shortfall,
}: {
  /** The creator's photo, added to the set unedited; null for an uploaded dataset. */
  yourPhoto: { url: string; onOpen: () => void } | null;
  rampUp: RampUp;
  failedCount: number;
  /** How many of `failedCount` the creator stopped. */
  stoppedCount: number;
  /** Some image shows a likeness score, so the bar explains it. */
  likenessShown: boolean;
  /** Finished images with no caption yet. */
  missingCaptions: number;
  /** Set while captions are being written. */
  captionProgress: { done: number; total: number } | null;
  disabled: boolean;
  retrying: boolean;
  onRetryFailed: () => void;
  onWriteCaptions: () => void;
  /** Set when the set holds fewer images than the plan; `belowMinimum` when training would refuse it. */
  shortfall: { count: number; planned: number; belowMinimum: boolean } | null;
}) {
  const writeMissing = missingCaptions > 0 && !captionProgress;
  const allStopped = failedCount > 0 && stoppedCount === failedCount;
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-200">
        {yourPhoto ? (
          <button
            type="button"
            onClick={yourPhoto.onOpen}
            title={t("dataset.reference_note")}
            className="inline-flex cursor-pointer items-center gap-2 rounded-2 border-0 bg-transparent p-[0px] text-left text-muted-foreground hover:text-foreground pointer-coarse:min-h-(--touch-target-min)"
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
              <Badge intent="bad">{t(allStopped ? "dataset.stopped_count" : "dataset.failed_count", { count: failedCount })}</Badge>
              <Button
                size="sm"
                busy={retrying}
                reserveSpinner
                disabled={disabled && !retrying}
                onClick={onRetryFailed}
              >
                {t(allStopped ? "dataset.retry_stopped" : "dataset.retry_failed")}
              </Button>
            </>
          ) : null}
          {writeMissing ? (
            <Button size="sm" disabled={disabled} onClick={onWriteCaptions}>
              {tCount("dataset.write_captions", missingCaptions)}
            </Button>
          ) : null}
        </span>
      </div>
      {likenessShown ? <p className="m-0 text-caption text-muted-foreground">{t("dataset.likeness_hint")}</p> : null}
      {shortfall ? (
        <Banner intent="warn">
          {[
            t("dataset.shortfall", { count: shortfall.count, planned: shortfall.planned }),
            shortfall.belowMinimum ? t("dataset.shortfall_minimum", { minimum: MIN_TRAINING_IMAGES }) : null,
          ]
            .filter(Boolean)
            .join(" ")}
        </Banner>
      ) : null}
      <RampUpLine rampUp={rampUp} />
    </div>
  );
}

/**
 * What to do with the ticked images. It rides with the stage's main action rather than in
 * the Review bar, so it stays in reach while the creator ticks images far down the
 * gallery: in the sticky header on a desktop, in the bottom bar on a phone.
 */
export function SelectionActions({
  count,
  disabled,
  onRegenerate,
  onRemove,
  onClear,
}: {
  count: number;
  disabled: boolean;
  onRegenerate: () => void;
  onRemove: () => void;
  onClear: () => void;
}) {
  return (
    <div
      role="group"
      aria-label={t("dataset.selection_label")}
      // A row of its own above Continue on a phone; the bar's `flex-1` on every child
      // would otherwise squeeze it into a column beside the button.
      className="flex flex-wrap items-center gap-2 text-200 max-lg:basis-full!"
    >
      <span className="tabular-nums">{tCount("dataset.selected_count", count)}</span>
      <Button size="sm" disabled={disabled} onClick={onRegenerate}>
        {t("dataset.regenerate_selected")}
      </Button>
      <Button size="sm" variant="danger" disabled={disabled} onClick={onRemove}>
        {t("dataset.remove_selected")}
      </Button>
      <Button size="sm" variant="ghost" onClick={onClear}>
        {t("dataset.clear_selection")}
      </Button>
    </div>
  );
}
