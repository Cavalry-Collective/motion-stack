import { type VariantProps, cva } from "class-variance-authority";
import type { ReactNode } from "react";

import { cn } from "@/lib/cn";

/**
 * The image frame every gallery, dataset and reference tile uses (design/app.css
 * `.thumb`). Until a render exists it shows the gradient placeholder; once it does,
 * the same frame wraps an `<img>` so the grid never reflows between the two states.
 */
const thumb = cva(
  "relative grid place-items-center overflow-hidden rounded-1 border border-border text-caption text-muted-foreground",
  {
    variants: {
      ratio: {
        portrait: "aspect-[3/4]",
        square: "aspect-square",
        wide: "aspect-[4/3]",
      },
      /** Three gradient rotations so a grid of placeholders doesn't look tiled. */
      tone: {
        a: "bg-linear-[150deg,var(--thumb-from),var(--thumb-mid)_55%,var(--thumb-to)]",
        b: "bg-linear-[30deg,var(--thumb-to),var(--thumb-mid)_60%,var(--thumb-from)]",
        c: "bg-linear-[200deg,var(--thumb-mid),var(--thumb-from)_70%,var(--thumb-to)]",
        /** Nothing here yet — the dashed "slot is free" frame. */
        empty: "border-dashed bg-muted",
        /** Calm backdrop for a letterboxed image, where a gradient would read as content. */
        plain: "bg-muted",
      },
    },
    defaultVariants: { ratio: "portrait", tone: "a" },
  },
);

export type ThumbProps = VariantProps<typeof thumb> & {
  /** Short caption chip drawn over the placeholder (a slot id, "empty", …). */
  caption?: ReactNode;
  children?: ReactNode;
  className?: string;
};

export function Thumb({ ratio, tone, caption, children, className }: ThumbProps) {
  return (
    <div className={cn(thumb({ ratio, tone }), className)}>
      {children}
      {caption ? (
        <span className="relative rounded-1 border border-border bg-card px-2 py-1 font-mono">
          {caption}
        </span>
      ) : null}
    </div>
  );
}
