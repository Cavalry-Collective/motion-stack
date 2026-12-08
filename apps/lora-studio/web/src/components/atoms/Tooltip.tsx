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
 * share a delay, and a local provider keeps the app shell free of a concern only fields
 * use so far. Move it up if a screen ever wants a row of them.
 *
 * A tooltip is never the only carrier of its text — it appears on hover and focus, so
 * anything that must always be available belongs in the accessibility tree too (see
 * `Field`, which keeps the same words in a visually-hidden description).
 */
export function Tooltip({
  content,
  children,
  side = "top",
  open,
  onOpenChange,
  className,
}: {
  content: ReactNode;
  children: ReactNode;
  side?: "top" | "right" | "bottom" | "left";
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
            sideOffset={8}
            // Keeps the tip a gutter away from the screen edge on a phone.
            collisionPadding={16}
            className={cn(
              "z-tooltip max-w-[min(var(--measure),calc(100vw-2*var(--gutter-screen)))] rounded-1 border border-border bg-card px-2 py-1",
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
