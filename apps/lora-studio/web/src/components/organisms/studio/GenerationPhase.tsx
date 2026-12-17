import { ProgressBar } from "@/components/atoms/ProgressBar";
import { SegmentedProgress } from "@/components/molecules/SegmentedProgress";
import { t, tCount } from "@/i18n";

import { BAND_TITLE_KEY } from "../wizard/composition-model";
import { estimateJobMinutes } from "../wizard/plan-model";
import type { BandProgress, GenerationProgress, RampUp } from "./dataset-stage-model";

/**
 * The Generating bar (design/studio-redesign.html `.gen-bar`): how many are done, any
 * that failed, and roughly how long the rest will take. The images fill in below it.
 * The header holds only Stop: progress is shown here, never as a disabled button.
 *
 * A composed plan splits the bar by band (Close-up, Bust, Full body), each segment as
 * wide as its band, so the creator sees which part of the set is ready. The stage rail
 * already draws the stack mark, so the bar does not draw a second one.
 */
export function GenerationPhase({
  progress,
  bands,
  rampUp,
}: {
  progress: GenerationProgress;
  /** Null for a plan without bands, which keeps one bar. */
  bands: BandProgress[] | null;
  rampUp: RampUp;
}) {
  const { done, failed, total, remaining } = progress;
  const summary = total > 0 ? t("dataset.progress", { done, total }) : t("dataset.starting");
  return (
    <div className="grid gap-2 text-200">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="tabular-nums">
          {/* Until the batch lists its images there is nothing to count yet. */}
          {total > 0 && done === total ? t("dataset.progress_all", { count: total }) : summary}
          {failed > 0 ? <span className="text-destructive"> · {t("dataset.failed_count", { count: failed })}</span> : null}
        </span>
        {/* The estimate is per-image arithmetic and knows nothing of the GPU queue, so it
            stays away while anything is waiting for a GPU. */}
        {remaining > 0 && rampUp.waiting === 0 ? (
          <span className="text-caption text-muted-foreground tabular-nums">
            {t("dataset.time_left", { minutes: estimateJobMinutes(remaining) })}
          </span>
        ) : null}
      </div>
      {bands ? (
        <SegmentedProgress
          label={summary}
          intent="info"
          active={remaining > 0}
          segments={bands.map((band) => ({
            id: band.band,
            caption: t("dataset.band_progress", { band: t(BAND_TITLE_KEY[band.band]), done: band.done, total: band.total }),
            settled: band.done + band.failed,
            total: band.total,
          }))}
        />
      ) : (
        <ProgressBar
          intent="info"
          active={remaining > 0}
          value={total > 0 ? ((done + failed) / total) * 100 : 0}
          label={t("dataset.progress", { done, total })}
        />
      )}
      <RampUpLine rampUp={rampUp} />
    </div>
  );
}

/** What the workers are doing: making images, loading the model, or waiting for a GPU. */
export function RampUpLine({ rampUp }: { rampUp: RampUp }) {
  const { waiting, loading, working, waitingForMs } = rampUp;
  const parts = [
    working > 0 ? tCount("dataset.ramp_working", working) : null,
    loading > 0 ? tCount("dataset.ramp_loading", loading) : null,
    waiting > 0
      ? waitingForMs === null
        ? t("dataset.ramp_waiting_brief")
        : tCount("dataset.ramp_waiting", waiting, { wait: formatWait(waitingForMs) })
      : null,
  ].filter((part): part is string => part !== null);
  if (parts.length === 0) return null;
  return (
    <p className="text-caption text-muted-foreground tabular-nums" aria-live="polite">
      {parts.join(" · ")}
    </p>
  );
}

export function formatWait(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return seconds < 60 ? t("dataset.wait_seconds", { seconds }) : t("dataset.wait_minutes", { minutes: Math.floor(seconds / 60) });
}
