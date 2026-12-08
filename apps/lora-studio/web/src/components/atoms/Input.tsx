import type { InputHTMLAttributes, Ref } from "react";

import { cn } from "@/lib/cn";

/**
 * Shared shape for `.input` / `.select` / `.textarea` in design/app.css. A control marked
 * `aria-invalid` takes the error border whoever set it: `Field` marks its control that
 * way without passing `invalid`, and the field then stayed grey beside its error line.
 */
export const controlClassName = [
  "w-full min-w-0 rounded-control border border-border-strong bg-card",
  "px-(--control-padding-x) text-200 leading-tight text-foreground",
  "aria-invalid:border-2 aria-invalid:border-destructive",
].join(" ");

/** The two-pixel danger border the mockup's error field carries. */
export const controlInvalidClassName = "border-2 border-destructive";

/**
 * The shared height/type treatment for a small control — one place for Input and Select.
 * On a touch screen a control grows to the same 44 px as the Button beside it.
 */
export const controlSizeClassName = {
  md: "h-(--control-height) pointer-coarse:min-h-(--touch-target-min)",
  sm: "h-(--control-height-sm) px-2 text-caption pointer-coarse:min-h-(--touch-target-min)",
} as const;

// The native `size` attribute (a column count) is dropped in favour of the app-wide
// size scale, so every sizeable primitive spells the prop the same way.
export type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "size"> & {
  invalid?: boolean;
  size?: "md" | "sm";
  /** React 19 passes `ref` as a prop; a field that takes focus on demand needs it. */
  ref?: Ref<HTMLInputElement>;
};

export function Input({ className, invalid, size = "md", ...props }: InputProps) {
  return (
    <input
      aria-invalid={invalid || undefined}
      className={cn(
        controlClassName,
        controlSizeClassName[size],
        invalid && controlInvalidClassName,
        className,
      )}
      {...props}
    />
  );
}
