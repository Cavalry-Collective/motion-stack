import { Slot } from "@radix-ui/react-slot";
import { type VariantProps, cva } from "class-variance-authority";
import type { HTMLAttributes, Ref } from "react";

import { cn } from "@/lib/cn";

/**
 * design/app.css `.card` — the app's only raised surface. Surfaces follow the
 * ladder: never nest a card in a card (guide → Surfaces & elevation); use `Inset`
 * for a quieter block inside one.
 */
const card = cva("border border-border bg-card shadow-1", {
  variants: {
    padding: {
      md: "rounded-2 p-(--box-padding)",
      lg: "rounded-3 p-(--box-padding-lg)",
      /** For a card whose child owns the edges (a table, a full-bleed image). */
      none: "overflow-hidden rounded-2 p-0",
    },
  },
  defaultVariants: { padding: "md" },
});

export type CardProps = HTMLAttributes<HTMLDivElement> &
  VariantProps<typeof card> & {
    /** Lets the card *be* the form/article it contains, as the mockups do. */
    asChild?: boolean;
    ref?: Ref<HTMLDivElement>;
  };

export function Card({ className, padding, asChild = false, ...props }: CardProps) {
  const Component = asChild ? Slot : "div";
  return <Component className={cn(card({ padding }), className)} {...props} />;
}
