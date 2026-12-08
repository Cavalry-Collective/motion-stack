import type { SelectHTMLAttributes } from "react";

import { cn } from "@/lib/cn";

import { controlClassName, controlInvalidClassName, controlSizeClassName } from "./Input";

/**
 * The native select, wearing the shared control shape (design/app.css `.select`).
 * Radix's Select is reserved for a listbox that needs rich options — a plain enum
 * picker stays native so it keeps platform keyboard behaviour for free.
 */
// `size` (native row count) is dropped for the same reason Input drops it.
export type SelectProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, "size"> & {
  invalid?: boolean;
  size?: "md" | "sm";
};

/**
 * Without `appearance-none` the browser keeps drawing its own control on top of the
 * shared shape — on macOS a rounded button and a blue chevron — so the field read as an
 * unstyled native select next to every Input beside it. Resetting it means supplying the
 * chevron ourselves: a background image from a per-scheme token (globals.css
 * `--select-chevron`), which keeps this atom a single `<select>` rather than a wrapper
 * that would change what a caller's className applies to. `pr-5` is the room it needs;
 * `controlClassName`'s own `px` still sets the left inset.
 */
const selectChevronClassName = [
  "appearance-none cursor-pointer bg-(image:--select-chevron) bg-no-repeat",
  "bg-[position:right_var(--spacing-2)_center] bg-[size:var(--icon-size-sm)] pr-5",
].join(" ");

export function Select({ className, invalid, size = "md", ...props }: SelectProps) {
  return (
    <select
      aria-invalid={invalid || undefined}
      className={cn(
        controlClassName,
        controlSizeClassName[size],
        selectChevronClassName,
        invalid && controlInvalidClassName,
        className,
      )}
      {...props}
    />
  );
}
