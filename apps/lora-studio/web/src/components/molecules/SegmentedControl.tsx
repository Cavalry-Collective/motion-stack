import * as ToggleGroup from "@radix-ui/react-toggle-group";
import { type VariantProps, cva } from "class-variance-authority";
import { useLayoutEffect, useRef } from "react";

import { cn } from "@/lib/cn";

/**
 * A small exclusive choice shown as a pill group (design/studio-redesign.html `.seg`).
 * Radix ToggleGroup owns roving focus and the arrow keys; in single mode it exposes a
 * radio group, which is the correct semantics for "one of these". The selected option
 * is a raised card surface on a muted track — never the primary colour, which is kept
 * for the one primary action per view (FR-030). That surface is one thumb behind the
 * options that glides to the new choice, so the eye follows the change.
 *
 * On a touch screen each option is at least a fingertip (44 px) tall and the track
 * grows to hold it; a mouse keeps the compact control height.
 *
 * `fill` is for a control in a narrow column: below the sm breakpoint the track spans the
 * column and the options share it with tighter padding, so none runs past the edge.
 */
const track = cva("relative inline-flex max-w-full items-stretch rounded-2 border border-border bg-muted p-1", {
  variants: {
    size: {
      md: "h-(--control-height) pointer-coarse:h-auto",
      sm: "h-(--control-height-sm) pointer-coarse:h-auto",
    },
    fill: { true: "w-full sm:w-auto", false: "" },
  },
  defaultVariants: { size: "md", fill: false },
});

const option = cva(
  [
    "relative z-1 inline-flex min-w-0 cursor-pointer items-center justify-center rounded-1 border-0 bg-transparent",
    "font-medium leading-tight whitespace-nowrap text-muted-foreground",
    "transition-colors duration-(--duration-fast) ease-standard hover:text-foreground",
    "data-[state=on]:text-foreground",
    "disabled:cursor-not-allowed disabled:text-foreground-disabled",
    "pointer-coarse:min-h-(--touch-target-min)",
  ],
  {
    variants: {
      size: {
        md: "px-3 text-200",
        sm: "px-(--control-padding-x-sm) text-caption",
      },
      // flex-auto shares the spare width by each label's length, so the longest keeps room.
      // The spacing scale has no 0 step, so the zero min-width is written out.
      fill: { true: "min-w-[0px] flex-auto", false: "" },
    },
    compoundVariants: [
      { fill: true, size: "md", className: "px-1 sm:px-3" },
      { fill: true, size: "sm", className: "px-1 sm:px-(--control-padding-x-sm)" },
    ],
    defaultVariants: { size: "md", fill: false },
  },
);

export type SegmentedOption<T extends string> = {
  value: T;
  label: string;
  disabled?: boolean;
};

export type SegmentedControlProps<T extends string> = VariantProps<typeof track> & {
  options: readonly SegmentedOption<T>[];
  value: T;
  onValueChange: (value: T) => void;
  /** The group's accessible name. */
  label: string;
  /** A line that explains the group, such as why it is locked. */
  "aria-describedby"?: string;
  disabled?: boolean;
  className?: string;
};

export function SegmentedControl<T extends string>({
  options,
  value,
  onValueChange,
  label,
  size,
  fill,
  disabled,
  className,
  "aria-describedby": describedBy,
}: SegmentedControlProps<T>) {
  const trackRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLSpanElement>(null);

  // The thumb is placed over the chosen option from the layout. Its width snaps to the
  // new option and only its translate eases, since width is a layout property. It is
  // placed again whenever the track resizes, as a `fill` track does with its column.
  useLayoutEffect(() => {
    const trackElement = trackRef.current;
    const thumb = thumbRef.current;
    if (!trackElement || !thumb) return;
    const place = () => {
      const chosen = trackElement.querySelector<HTMLElement>('[data-state="on"]');
      thumb.hidden = !chosen;
      if (!chosen) return;
      thumb.style.width = `${chosen.offsetWidth}px`;
      thumb.style.height = `${chosen.offsetHeight}px`;
      thumb.style.translate = `${chosen.offsetLeft}px ${chosen.offsetTop}px`;
    };
    place();
    // Only moves after the first placement glide; the first one lands in place.
    const frame = requestAnimationFrame(() => {
      thumb.dataset.placed = "";
    });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(trackElement);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [value, options]);

  return (
    <ToggleGroup.Root
      ref={trackRef}
      type="single"
      aria-label={label}
      aria-describedby={describedBy}
      value={value}
      disabled={disabled}
      // Radix lets a single group be emptied by pressing the selected item again; a
      // segmented control always has a selection, so that empty value is ignored.
      onValueChange={(next) => {
        if (next) onValueChange(next as T);
      }}
      className={cn(track({ size, fill }), className)}
    >
      <span
        ref={thumbRef}
        aria-hidden
        className={cn(
          "pointer-events-none absolute top-[0px] left-[0px] rounded-1 bg-card shadow-1",
          "data-placed:transition-[translate] data-placed:duration-(--duration-fast) data-placed:ease-standard",
        )}
      />
      {options.map((item) => (
        <ToggleGroup.Item
          key={item.value}
          value={item.value}
          disabled={item.disabled}
          className={cn(option({ size, fill }))}
        >
          {item.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}
