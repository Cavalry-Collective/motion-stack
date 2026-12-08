import type { HTMLAttributes } from "react";

import { cn } from "@/lib/cn";

/**
 * design/app.css `.inset` — a background shift, the second rung of the surface
 * ladder. Use it inside a card instead of nesting another card.
 */
export function Inset({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "rounded-1 bg-muted px-(--box-padding) py-(--box-padding-sm)",
        className,
      )}
      {...props}
    />
  );
}
