import type { ReactNode } from "react";

import { cn } from "@/lib/cn";

/**
 * A stage's main action, passed to its PageHeader. At `lg` and up it sits in the header.
 * Below that it pins to the bottom of the screen, full width, so it is still in reach
 * after a long scroll through photos or tiles. One element placed two ways by CSS, so
 * there is only ever one primary on screen. StudioLayout keeps room for the bar under the
 * content, so the last tile is never covered.
 */
export function StageMainAction({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      data-stage-main-action
      className={cn(
        "max-lg:fixed max-lg:inset-x-[0px] max-lg:bottom-[0px] max-lg:z-chrome",
        "max-lg:border-t max-lg:border-border max-lg:bg-card",
        "max-lg:px-(--gutter-screen) max-lg:pt-3 max-lg:pb-[calc(var(--spacing-3)+env(safe-area-inset-bottom,0px))]",
        "max-lg:[&>*]:w-full",
        className,
      )}
    >
      {children}
    </div>
  );
}
