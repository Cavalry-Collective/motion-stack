import type { ReactNode } from "react";

import { cn } from "@/lib/cn";

/**
 * The rail-plus-content scaffold Settings and the wizard's sub-stepped tabs share:
 * a narrow leading rail that collapses above the content below `lg`. A template so
 * the two screens can't drift (SettingsNav's doc note used to admit the copy).
 */
export function RailLayout({
  rail,
  children,
  className,
}: {
  rail: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[11rem_minmax(0,1fr)] lg:items-start lg:gap-5", className)}>
      {rail}
      <div className="min-w-0">{children}</div>
    </div>
  );
}
