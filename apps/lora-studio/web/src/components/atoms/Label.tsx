import * as RadixLabel from "@radix-ui/react-label";
import type { ComponentPropsWithoutRef } from "react";

import { cn } from "@/lib/cn";

/**
 * Radix's Label — clicking it focuses the control even when the control is a custom
 * widget (stacks/vercel-csr/frontend.md: Radix is the headless foundation).
 */
export type LabelProps = ComponentPropsWithoutRef<typeof RadixLabel.Root>;

export function Label({ className, ...props }: LabelProps) {
  return (
    <RadixLabel.Root
      className={cn("text-200 leading-tight font-medium text-foreground", className)}
      {...props}
    />
  );
}
