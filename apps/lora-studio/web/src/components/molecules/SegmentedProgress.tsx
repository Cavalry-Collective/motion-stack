import { ProgressBar } from "@/components/atoms/ProgressBar";
import type { ProgressBarProps } from "@/components/atoms/ProgressBar";
import { cn } from "@/lib/cn";

export type ProgressSegment = {
  id: string;
  /** The words under the segment, which also name its bar ("Close-up 4/6"). */
  caption: string;
  /** Work in this segment that has ended either way. It sets the fill. */
  settled: number;
  total: number;
};

/**
 * One progress bar split into parts of a whole, each part as wide as its share of the
 * work and captioned under its own track. For a job whose parts finish at different
 * times, so the reader sees which part is done as well as how much.
 */
export function SegmentedProgress({
  label,
  segments,
  intent,
  active = false,
}: {
  /** What the whole bar measures, for assistive technology. */
  label: string;
  segments: ProgressSegment[];
  intent?: ProgressBarProps["intent"];
  /** The work is moving now; segments still filling show the sweep. */
  active?: boolean;
}) {
  return (
    <div role="group" aria-label={label} className="flex w-full gap-1">
      {segments.map((segment) => {
        const complete = segment.total > 0 && segment.settled >= segment.total;
        return (
          // Grows by its share of the work from a zero basis, so the widths are the shares.
          <div key={segment.id} className="grid min-w-[0px] basis-[0px] gap-1" style={{ flexGrow: segment.total }}>
            <ProgressBar
              value={segment.total > 0 ? (segment.settled / segment.total) * 100 : 0}
              label={segment.caption}
              intent={intent}
              active={active && !complete}
              className="min-w-[0px]"
            />
            <span
              aria-hidden
              className={cn(
                // A phone's segment can be narrower than its caption, so the caption wraps
                // there rather than losing the count at its end.
                "font-mono text-caption tracking-caps uppercase tabular-nums max-sm:leading-tight sm:truncate",
                complete ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {segment.caption}
            </span>
          </div>
        );
      })}
    </div>
  );
}
