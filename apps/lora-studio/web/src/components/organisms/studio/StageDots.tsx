import { cn } from "@/lib/cn";
import { STUDIO_STAGES } from "@/lib/routes";

import { stageStatus } from "./stage-model";
import type { StageProgress } from "./stage-model";

/**
 * One dot per studio stage, in order: filled once done, ringed while current, hollow ahead.
 * Decorative: the words beside it carry the same count for assistive technology.
 */
export function StageDots({ progress, className }: { progress: StageProgress; className?: string }) {
  return (
    <span aria-hidden className={cn("inline-flex items-center gap-1", className)}>
      {STUDIO_STAGES.map((stage) => {
        const status = stageStatus(stage, progress);
        return (
          <span
            key={stage}
            data-stage-dot={status}
            className={cn(
              "size-2 rounded-round border",
              status === "done" && "border-foreground bg-foreground",
              status === "current" && "border-foreground",
              status === "locked" && "border-border-strong",
            )}
          />
        );
      })}
    </span>
  );
}
