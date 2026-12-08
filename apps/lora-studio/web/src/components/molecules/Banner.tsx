import { type VariantProps, cva } from "class-variance-authority";
import type { HTMLAttributes } from "react";

import { cn } from "@/lib/cn";

/** design/app.css `.banner` — a page-level notice, never a toast substitute. */
const banner = cva("flex items-start gap-3 rounded-2 border p-(--box-padding) text-200", {
  variants: {
    intent: {
      info: "border-info-border bg-info-subtle",
      warn: "border-warning-border bg-warning-subtle",
      bad: "border-destructive-border bg-destructive-subtle",
      /** Something the user needed to do is done, such as saving recovery codes. */
      success: "border-success-border bg-success-subtle",
      /** A busy/in-progress notice tied to the accent, not a semantic status. */
      accent: "border-primary/40 bg-primary-subtle",
    },
  },
  defaultVariants: { intent: "info" },
});

export type BannerProps = HTMLAttributes<HTMLDivElement> & VariantProps<typeof banner>;

export function Banner({ className, intent, ...props }: BannerProps) {
  return <div className={cn(banner({ intent }), className)} {...props} />;
}
