import type { HTMLAttributes, ReactNode } from "react";

import { cn } from "@/lib/cn";

/**
 * A form's Cancel/Save row (design/app.css `.actionbar`). A trailing group so
 * secondary actions (Cancel) sit before the primary one, both pinned right.
 *
 * `placement` is which edge it divides from its content: Settings keeps its Save at
 * the foot of the form it saves; `top` suits a row that must stay reachable without
 * scrolling a long board (the wizard's step rows now go through WizardNav instead).
 *
 * `sticky` pins a bottom bar to the foot of the scrolling page while the form above it
 * is taller than the screen, so Save stays in reach; at the end of the form it rests in
 * its own place, below the last field rather than over it. Pinning slides the bar up
 * from the foot of the screen once; it plays when `data-pinned` appears, so typing more
 * never replays it, and leaving has no motion.
 */
export type ActionBarProps = HTMLAttributes<HTMLDivElement> & {
  trail?: ReactNode;
  placement?: "top" | "bottom";
  sticky?: boolean;
};

export function ActionBar({ className, trail, children, placement = "bottom", sticky = false, ...props }: ActionBarProps) {
  return (
    <div
      data-pinned={sticky || undefined}
      className={cn(
        "flex flex-wrap items-center gap-2 border-border",
        placement === "top"
          ? "mb-(--page-section-gap) border-b pb-4"
          : "mt-(--page-section-gap) border-t pt-4",
        // bottom-0 emits nothing on this spacing scale, hence the explicit offset.
        sticky && "sticky bottom-[0px] z-chrome bg-muted py-3",
        "data-pinned:animate-bar-rise motion-reduce:animate-none",
        className,
      )}
      {...props}
    >
      {children}
      {trail ? <span className="ml-auto flex flex-wrap items-center justify-end gap-2">{trail}</span> : null}
    </div>
  );
}
