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
    // justify-between rather than an auto margin on the trail: when the trail wraps
    // under the title on a phone, it starts at the left edge instead of floating right.
    <div className={cn("flex flex-wrap items-baseline justify-between gap-3", className)}>
      {typeof title === "string" ? (
        <Heading className="m-0 font-display text-300 leading-tight font-bold tracking-tight">
          {title}
        </Heading>
      ) : (
        title
      )}
      {trail ? (
        <span className="flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
          {trail}
        </span>
      ) : null}
    </div>
  );
}
