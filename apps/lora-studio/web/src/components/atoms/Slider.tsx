import * as SliderPrimitive from "@radix-ui/react-slider";

import { cn } from "@/lib/cn";

/**
 * The one range control (design/studio-redesign.html `.range`). Radix owns pointer
 * drag, keyboard steps and the slider ARIA; this layer only draws it: a foreground fill
 * on a neutral track and a card thumb ringed in the foreground colour, so the brand red
 * stays reserved for the primary action (FR-030).
 *
 * `onValueChange` fires on every step of a drag (for live previews); `onValueCommit`
 * fires once when the drag or key press ends.
 */
type SliderLabel = { "aria-label": string } | { "aria-labelledby": string };

export type SliderProps = SliderLabel & {
  value: number;
  onValueChange: (value: number) => void;
  onValueCommit?: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  /**
   * Labels spread evenly under the track, first at the minimum and last at the maximum.
   * They are visual landmarks only and stay out of the accessibility tree; give the
   * value its spoken meaning with `getAriaValueText`.
   */
  ticks?: readonly string[];
  /** Turns the numeric value into what a screen reader announces. */
  getAriaValueText?: (value: number) => string;
  className?: string;
};

export function Slider({
  value,
  onValueChange,
  onValueCommit,
  min = 0,
  max = 100,
  step = 1,
  disabled = false,
  ticks,
  getAriaValueText,
  className,
  ...label
}: SliderProps) {
  return (
    <div className={cn("grid", className)}>
      <SliderPrimitive.Root
        value={[value]}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onValueChange={([next]) => onValueChange(next)}
        onValueCommit={onValueCommit ? ([next]) => onValueCommit(next) : undefined}
        className="relative flex h-4 w-full touch-none items-center select-none data-disabled:cursor-not-allowed"
      >
        <SliderPrimitive.Track className="relative h-1 grow overflow-hidden rounded-round bg-border-strong">
          <SliderPrimitive.Range
            data-slot="range"
            className="absolute h-full bg-foreground data-disabled:bg-foreground-disabled"
          />
        </SliderPrimitive.Track>
        <SliderPrimitive.Thumb
          {...label}
          aria-valuetext={getAriaValueText?.(value)}
          aria-disabled={disabled || undefined}
          className={cn(
            "block size-3 cursor-grab rounded-round border-2 border-foreground bg-card shadow-1",
            "transition-colors duration-(--duration-fast) ease-standard active:cursor-grabbing",
            "data-disabled:cursor-not-allowed data-disabled:border-foreground-disabled",
          )}
        />
      </SliderPrimitive.Root>
      {ticks && ticks.length > 0 ? (
        <div aria-hidden="true" className="flex justify-between text-caption text-muted-foreground">
          {ticks.map((tick) => (
            <span key={tick}>{tick}</span>
          ))}
        </div>
      ) : null}
    </div>
  );
}
