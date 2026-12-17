import * as ToggleGroup from "@radix-ui/react-toggle-group";
import type { ReactNode, Ref } from "react";

import { chipClassName as chipShape } from "@/components/atoms/Chip";
import { cn } from "@/lib/cn";

export type ChoiceChip<T extends string> = { value: T; label: ReactNode };

/**
 * One choice out of a few, drawn as chips that wrap onto more lines. Radix ToggleGroup in
 * single mode owns the radio group semantics, roving focus and the arrow keys, as in
 * SegmentedControl; this is its shape for labels too long to share one track. The chosen
 * chip takes the neutral selected state, never the primary red.
 *
 * Pressing the chosen chip again keeps it chosen: a radio group is never emptied.
 */
export function ChoiceChips<T extends string>({
  options,
  value,
  onValueChange,
  label,
  labelledBy,
  ref,
  className,
  chipClassName,
}: {
  options: readonly ChoiceChip<T>[];
  value: T | null;
  onValueChange: (value: T) => void;
  /** The group's accessible name, when no visible heading names it. */
  label?: string;
  /** The id of the visible text that names the group. */
  labelledBy?: string;
  ref?: Ref<HTMLDivElement>;
  className?: string;
  chipClassName?: string;
}) {
  return (
    <ToggleGroup.Root
      ref={ref}
      type="single"
      aria-label={label}
      aria-labelledby={labelledBy}
      value={value ?? ""}
      onValueChange={(next) => {
        if (next) onValueChange(next as T);
      }}
      className={cn("flex flex-wrap gap-2", className)}
    >
      {options.map((option) => (
        <ToggleGroup.Item
          key={option.value}
          value={option.value}
          className={cn(
            chipShape,
            "cursor-pointer transition-colors duration-fast ease-standard hover:bg-background active:bg-background",
            "data-[state=on]:border-foreground data-[state=on]:bg-accent",
            "pointer-coarse:min-h-(--touch-target-min) max-sm:min-h-(--touch-target-min)",
            chipClassName,
          )}
        >
          {option.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}
