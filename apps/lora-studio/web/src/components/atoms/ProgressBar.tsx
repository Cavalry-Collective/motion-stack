import { cn } from "@/lib/cn";

/**
 * design/app.css `.progress`. Determinate only — an unknown-length wait is a
 * skeleton or a busy control, not a bar that never fills.
 */
export type ProgressBarProps = {
  /** 0–100. Values outside the range are clamped rather than overflowing the track. */
  value: number;
  /** What the bar measures — required, since a bare bar announces nothing. */
  label: string;
  intent?: "accent" | "info" | "ok" | "bad";
  /**
   * The work is moving now. A soft band of light passes along the filled part, so a long
   * wait between updates still looks alive. Hidden under reduced motion.
   */
  active?: boolean;
  className?: string;
};

const FILL_CLASSNAME = {
  accent: "bg-primary",
  // Work in progress that is not the screen's primary action (specs/010-redesign FR-030).
  info: "bg-info",
  ok: "bg-success",
  bad: "bg-destructive",
} as const;

export function ProgressBar({ value, label, intent = "accent", active = false, className }: ProgressBarProps) {
  const percent = Math.min(100, Math.max(0, Math.round(value)));

  return (
    <span
      role="progressbar"
      aria-label={label}
      aria-valuenow={percent}
      aria-valuemin={0}
      aria-valuemax={100}
      className={cn(
        "block h-2 w-full min-w-(--progress-min-width) overflow-hidden rounded-round border border-border bg-muted",
        className,
      )}
    >
      {/* The fill spans the track and is scaled from the left, so a new value glides
          there instead of jumping: scale is composited, where width would re-lay the
          page. The sweep sits inside the fill and is scaled with it, so it only ever
          crosses the filled part. */}
      <span
        className={cn(
          "relative block h-full w-full origin-left overflow-hidden",
          "transition-[scale] duration-(--duration-base) ease-standard motion-reduce:transition-none",
          FILL_CLASSNAME[intent],
        )}
        style={{ scale: `${percent / 100} 1` }}
      >
        {active ? (
          <span
            aria-hidden
            className="absolute h-full w-full animate-sweep bg-linear-[90deg,transparent_30%,var(--sweep),transparent_70%] motion-reduce:hidden"
          />
        ) : null}
      </span>
    </span>
  );
}
