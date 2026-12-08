import { type VariantProps, cva } from "class-variance-authority";
import type { HTMLAttributes } from "react";

import { cn } from "@/lib/cn";

/**
 * Status pill — design/app.css `.badge`. Intent is never carried by colour alone:
 * the badge always holds its own words (guide → Colour).
 */
const badge = cva(
  [
    "inline-flex items-center gap-1 whitespace-nowrap",
    "rounded-round border px-2 py-1",
    "text-caption font-medium leading-tight",
  ],
  {
    variants: {
      intent: {
        neutral: "border-border bg-muted text-muted-foreground",
        ok: "border-success-border bg-success-subtle text-success",
        warn: "border-warning-border bg-warning-subtle text-warning",
        bad: "border-destructive-border bg-destructive-subtle text-destructive",
        info: "border-info-border bg-info-subtle text-info",
      },
    },
    defaultVariants: { intent: "neutral" },
  },
);

export type BadgeProps = HTMLAttributes<HTMLSpanElement> & VariantProps<typeof badge>;

export function Badge({ className, intent, ...props }: BadgeProps) {
  return <span className={cn(badge({ intent }), className)} {...props} />;
}
