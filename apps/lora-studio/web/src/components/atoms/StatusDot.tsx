import { type VariantProps, cva } from "class-variance-authority";

import { cn } from "@/lib/cn";

/**
 * The small round state marker (a dirty section, a running job, a live sub-step).
 * With a `label` it is announced as an image; without one it is decorative and the
 * adjacent text must carry the meaning — never colour alone (guide → Colour).
 */
const statusDot = cva("block size-2 flex-none rounded-round", {
  variants: {
    intent: {
      accent: "bg-primary",
      ok: "bg-success",
      warn: "bg-warning",
      bad: "bg-destructive",
      neutral: "bg-border",
    },
  },
  defaultVariants: { intent: "accent" },
});

export type StatusDotProps = VariantProps<typeof statusDot> & {
  label?: string;
  className?: string;
};

export function StatusDot({ intent, label, className }: StatusDotProps) {
  return (
    <span
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn(statusDot({ intent }), className)}
    />
  );
}
