import { t } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { cn } from "@/lib/cn";

import { formatWait } from "./GenerationPhase";
import type { WorkerActivity } from "./worker-activity";

/** The words for each step a GPU job takes before and after its own work. */
export const WORKER_STEP_LABELS: Record<
  Exclude<WorkerActivity["kind"], "waiting" | "working">,
  MessageKey
> = {
  starting: "activity.starting",
  downloading: "activity.downloading",
  loading: "activity.loading",
  saving: "activity.saving",
};

/** One line naming the step a GPU job is on before, and after, its own work. */
export function WorkerActivityLine({
  activity,
  working,
  className,
}: {
  activity: WorkerActivity;
  working: string;
  className?: string;
}) {
  const text =
    activity.kind === "waiting"
      ? t("activity.waiting", { wait: formatWait(activity.waitedMs) })
      : activity.kind === "working"
        ? working
        : t(WORKER_STEP_LABELS[activity.kind]);
  return (
    <span
      className={cn("text-caption text-muted-foreground tabular-nums", className)}
    >
      {text}
    </span>
  );
}
