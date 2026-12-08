import { type VariantProps, cva } from "class-variance-authority";

import { cn } from "@/lib/cn";

/**
 * The numbered step marker every stepper draws: the position while a step is ahead,
 * a ✓ once it is done. One atom so the wizard's rails and the plan form's stepper
 * can't drift apart in size, done-colour, or glyph.
 */
const stepDot = cva(
  "grid flex-none place-items-center rounded-round border bg-card font-mono leading-none",
  {
    variants: {
      size: {
        sm: "size-4 text-caption",
        md: "size-5 text-200",
      },
      state: {
        upcoming: "border-border-strong text-muted-foreground",
        active: "border-foreground bg-foreground text-foreground-inverse",
        done: "border-success-border bg-success-subtle text-success",
        locked: "border-border text-foreground-disabled",
      },
    },
    defaultVariants: { size: "sm", state: "upcoming" },
  },
);

export type StepDotProps = VariantProps<typeof stepDot> & {
  /** 1-based position — what the dot shows until the step is done. */
  position: number;
  className?: string;
};

export function StepDot({ position, size, state, className }: StepDotProps) {
  return (
    <span className={cn(stepDot({ size, state }), className)}>
      {state === "done" ? "✓" : position}
    </span>
  );
}
