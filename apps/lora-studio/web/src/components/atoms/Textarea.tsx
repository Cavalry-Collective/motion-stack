import type { Ref, TextareaHTMLAttributes } from "react";

import { cn } from "@/lib/cn";

import { controlClassName, controlInvalidClassName } from "./Input";

export type TextareaProps = TextareaHTMLAttributes<HTMLTextAreaElement> & {
  invalid?: boolean;
  /** For a caller that moves focus back into the field, such as after a refused submit. */
  ref?: Ref<HTMLTextAreaElement>;
};

/** design/app.css `.textarea`: the control shape, but auto-height and resizable. */
export function Textarea({ className, invalid, rows = 3, ...props }: TextareaProps) {
  return (
    <textarea
      rows={rows}
      aria-invalid={invalid || undefined}
      className={cn(
        controlClassName,
        "h-auto resize-y py-2 leading-base",
        // A locked field must not look editable: the same faded fill a disabled Button has.
        "disabled:cursor-not-allowed disabled:bg-muted disabled:text-foreground-disabled",
        invalid && controlInvalidClassName,
        className,
      )}
      {...props}
    />
  );
}
