import { ProgressBar } from "@/components/atoms/ProgressBar";
import { t } from "@/i18n";

import { stageLabel } from "../studio/StageRail";
import { stageForStep } from "../studio/stage-model";
import type { Activity } from "./activity-model";

/**
 * What a LoRA is doing now (FR-025): running work with its progress and time left, or
 * a failure saying what failed and where. Nothing else, and never a button: actions
 * live in the row's menu (US5 scenario 1).
 */
export function ActivityCell({ activity }: { activity: Activity | undefined }) {
  if (!activity) return null;

  if (activity.kind === "failed") {
    return (
      <span className="text-200 text-destructive">
        {t("home.failed", { what: t(activity.label), stage: stageLabel(stageForStep(activity.job.currentStep)) })}
      </span>
    );
  }

  const { pct, minutesLeft } = activity;
  // Label, then status, then bar, always on their own lines, so every row in the column
  // reads the same way whatever the label's length.
  return (
    <span className="grid gap-1">
      <span className="grid text-200">
        {t(activity.label)}
        <span className="text-caption text-muted-foreground tabular-nums">
          {activity.job.status === "queued"
            ? t("home.queued")
            : minutesLeft !== null
              ? t("home.time_left", { minutes: minutesLeft })
              : pct !== null
                ? `${pct}%`
                : null}
        </span>
      </span>
      {activity.job.status === "running" && pct !== null ? (
        <ProgressBar intent="info" value={pct} label={`${t(activity.label)} ${pct}%`} />
      ) : null}
    </span>
  );
}
