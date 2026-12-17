import type { ButtonHTMLAttributes } from "react";

import { cn } from "@/lib/cn";

/** The one chip shape — design/app.css `.chip`. Both chips below wear it, and so does ChoiceChips. */
export const chipClassName = [
  "inline-flex items-center gap-1 whitespace-nowrap",
  "rounded-round border border-border bg-muted px-2 py-1",
  "text-caption font-medium text-foreground no-underline",
].join(" ");

/**
 * Pressable filter chip. Pressed state rides on `aria-pressed`, so the selection is
 * announced, not only tinted.
 */
export type ChipProps = ButtonHTMLAttributes<HTMLButtonElement> & { pressed?: boolean };

export function Chip({ className, pressed = false, type = "button", ...props }: ChipProps) {
  return (
    <button
      type={type}
      aria-pressed={pressed}
      className={cn(
        chipClassName,
        "cursor-pointer transition-colors duration-fast ease-standard",
        "hover:bg-background active:bg-background",
        // Pressed is a selected state, so it takes neutral emphasis.
        "aria-pressed:border-foreground aria-pressed:bg-accent",
        className,
      )}
      {...props}
    />
  );
}

/**
 * The removable chip a table toolbar shows for each active filter (design-guide.html →
 * Tables & grids → Filter state). A span rather than a `Chip`, because the ✕ is itself
 * the button and a button can't nest inside one.
 */
export function FilterChip({
  onRemove,
  removeLabel,
  className,
  children,
}: {
  onRemove: () => void;
  removeLabel: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <span className={cn(chipClassName, className)}>
      {children}
      <button
        type="button"
        onClick={onRemove}
        aria-label={removeLabel}
        className="cursor-pointer text-muted-foreground transition-colors duration-fast ease-standard hover:text-foreground"
      >
        ✕
      </button>
    </span>
  );
}
