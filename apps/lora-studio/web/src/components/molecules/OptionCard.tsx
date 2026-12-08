import type { HTMLAttributes, InputHTMLAttributes } from "react";

import { Radio } from "@/components/atoms/Radio";
import { cn } from "@/lib/cn";

/**
 * The radio-card picker (design/studio-redesign.html `.types` / `.type`) — the Subject
 * stage's LoRA type grid. Generic on purpose (no workflow vocabulary baked in) so it
 * stays in `molecules/` (apps/lora-studio/web/CLAUDE.md "No feature-specific atoms or
 * molecules"). The selected card takes a foreground border, never the primary colour,
 * which is kept for the one primary action per view (FR-030).
 */
export function OptionGrid({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("grid gap-2 sm:grid-cols-[repeat(auto-fit,minmax(13rem,1fr))]", className)}
      {...props}
    />
  );
}

export type OptionCardProps = InputHTMLAttributes<HTMLInputElement> & {
  title: string;
  captions?: string[];
  /** Optional pill under the title (e.g. "Alpha" on experimental types). */
  badge?: string;
};

export function OptionCard({
  className,
  title,
  captions = [],
  badge,
  disabled,
  ...props
}: OptionCardProps) {
  return (
    <label
      data-selected={props.checked || undefined}
      // content-start: a card stretched to a taller neighbour's row height would
      // otherwise share the spare height between its rows and drop its title.
      className={cn(
        "grid cursor-pointer content-start gap-1 rounded-2 border border-border-strong bg-card p-(--box-padding)",
        // The selected ring is the border plus an inset shadow, never a thicker border:
        // a 2 px border moved the card's content by a pixel on every pick.
        "hover:bg-accent has-[:checked]:border-foreground has-[:checked]:shadow-[inset_0_0_0_1px_var(--foreground)]",
        "transition-[border-color,box-shadow] duration-(--duration-fast) ease-standard",
        disabled && "cursor-not-allowed opacity-60",
        className,
      )}
    >
      {/* The title never wraps under the radio: a long one wraps beside it. The pill takes
          its own row under the title, so every card's title starts on the same line. */}
      <span className="flex items-start gap-2 text-200 font-medium">
        <Radio disabled={disabled} className="mt-[1px] size-(--icon-size-sm)" {...props} />
        <span>{title}</span>
      </span>
      {badge ? (
        <span className="justify-self-start rounded-round border border-border bg-muted px-2 py-1 text-caption font-medium text-muted-foreground">
          {badge}
        </span>
      ) : null}
      {captions.map((caption) => (
        <span key={caption} className="text-caption text-muted-foreground">
          {caption}
        </span>
      ))}
    </label>
  );
}
