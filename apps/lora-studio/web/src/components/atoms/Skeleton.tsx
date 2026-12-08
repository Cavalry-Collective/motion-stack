import type { HTMLAttributes } from "react";

import { cn } from "@/lib/cn";

/**
 * The loading state's building block. Match the final layout so content doesn't shift
 * in (apps/lora-studio/web/CLAUDE.md "Interaction feedback"). The pulse is disabled under
 * prefers-reduced-motion by Tailwind's motion-reduce variant.
 *
 * A solid block on `--border`, not a dashed outline: the guide's skeletons are simple
 * filled shapes standing in for content, and a dashed box already means "drop a file
 * here" everywhere else in this app (`Dropzone`, `EmptyState`). `--border` is also the
 * one neutral that reads against both surfaces it lands on — the page (`--muted`) and
 * a card (`--card`) — in either scheme; the old `bg-muted` fill was the page's own
 * colour, so the shapes were invisible except for their outline.
 */
export function Skeleton({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      aria-hidden
      className={cn("animate-skeleton rounded-1 bg-border", "motion-reduce:animate-none", className)}
      {...props}
    />
  );
}

/** One line of text-height skeleton — the most common shape. */
export function SkeletonLine({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <Skeleton className={cn("h-3 w-full", className)} {...props} />;
}
