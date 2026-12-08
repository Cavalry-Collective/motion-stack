import type { ReactNode } from "react";

import { cn } from "@/lib/cn";

/**
 * design/app.css `.section-head` — a section's title with its trailing meta or
 * controls. String titles are page sections (H3 by default; `as` picks the level so
 * headings still nest in order); callers that need a different semantic element can
 * pass a ReactNode explicitly.
 */
export function SectionHead({
  title,
  trail,
  as: Heading = "h3",
  className,
}: {
  title: ReactNode;
  trail?: ReactNode;
  as?: "h2" | "h3";
  className?: string;
}) {
  return (
    <div className={cn("flex flex-wrap items-baseline gap-3", className)}>
      {typeof title === "string" ? (
        <Heading className="m-0 font-display text-300 leading-tight font-bold tracking-tight">
          {title}
        </Heading>
      ) : (
        title
      )}
      {trail ? (
        <span className="ml-auto flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
          {trail}
        </span>
      ) : null}
    </div>
  );
}
