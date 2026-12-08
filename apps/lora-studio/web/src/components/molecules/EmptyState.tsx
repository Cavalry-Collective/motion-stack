import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/lib/cn";

/**
 * design/app.css `.empty`. An empty state is designed, not blank: it says why
 * there's nothing and offers the next action (apps/lora-studio/web/CLAUDE.md "Layering").
 * A failed load is an error state with a retry — not this.
 */
export type EmptyStateProps = {
  title: ReactNode;
  description?: ReactNode;
  /**
   * A lucide icon, e.g. `icon={SearchX}`. Decorative; hidden from assistive tech
   * since the title carries meaning. Text symbols are not accepted: "◻" and "⌕"
   * rendered as a tiny hollow square that read as a missing character.
   */
  icon?: LucideIcon;
  /**
   * A small illustration drawn in place of the icon, such as a first-use picture of what
   * the user is about to make. Decorative: the caller marks it hidden from assistive tech.
   */
  art?: ReactNode;
  action?: ReactNode;
  className?: string;
};

export function EmptyState({ title, description, icon: Icon, art, action, className }: EmptyStateProps) {
  return (
    <div
      className={cn(
        "grid justify-items-center gap-2 rounded-2 border border-dashed border-border-strong",
        "bg-card px-(--box-padding-lg) py-5 text-center",
        className,
      )}
    >
      {/* Sized in em so the icon matches the text-500 step (28 px) it replaces. */}
      {art ?? (Icon ? <Icon aria-hidden strokeWidth={2} className="size-[1em] text-500 text-muted-foreground" /> : null)}
      <strong className="text-300">{title}</strong>
      {description ? <p className="m-0 text-200 text-muted-foreground">{description}</p> : null}
      {action}
    </div>
  );
}
