import * as RadixTooltip from "@radix-ui/react-tooltip";
import type { ReactNode } from "react";

import { cn } from "@/lib/cn";

/**
 * Radix's tooltip mapped onto the project's tokens (stacks/vercel-csr/frontend.md: Radix is
 * the headless foundation). It carries the hover/focus behaviour, the escape-to-dismiss
 * and the positioning — none of which a `title` attribute gives you, and all of which a
 * hand-rolled one gets wrong.
 *
 * The provider is per-instance rather than app-wide: nothing here needs tooltips to
 * share a delay, and a local provider keeps the app shell free of a concern only a few
 * controls use. Move it up if a screen ever wants them to share a delay.
 *
 * A tooltip is never the only carrier of its text — it appears on hover and focus, so
 * anything that must always be available belongs in the accessibility tree too (see
 * `Field`, which keeps the same words in a visually-hidden description).
 */
export function Tooltip({
  content,
  children,
  side = "top",
  align = "center",
  open,
  onOpenChange,
  className,
}: {
  content: ReactNode;
  children: ReactNode;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  /** Controlled open state, for a trigger that also opens the tip on tap (see `Field`). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
}) {
  return (
    <RadixTooltip.Provider delayDuration={150}>
      <RadixTooltip.Root open={open} onOpenChange={onOpenChange}>
        <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
        <RadixTooltip.Portal>
          <RadixTooltip.Content
            side={side}
            align={align}
            sideOffset={8}
            // Keeps the tip a gutter away from the screen edge on a phone.
            collisionPadding={16}
            // Never wider than the room Radix measured on its side, so a tip beside its
            // trigger wraps instead of running off the screen.
            className={cn(
              "z-tooltip max-w-[min(var(--measure),calc(100vw-2*var(--gutter-screen)),var(--radix-tooltip-content-available-width))] rounded-1 border border-border bg-card px-2 py-1",
              "text-caption text-foreground shadow-2",
              className,
            )}
          >
            {content}
            <RadixTooltip.Arrow className="fill-card" />
          </RadixTooltip.Content>
        </RadixTooltip.Portal>
      </RadixTooltip.Root>
    </RadixTooltip.Provider>
  );
}
