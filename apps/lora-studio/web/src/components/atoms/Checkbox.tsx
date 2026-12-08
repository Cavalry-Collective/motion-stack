import { useEffect, useRef } from "react";
import type { InputHTMLAttributes } from "react";

import { cn } from "@/lib/cn";

/**
 * The native checkbox — platform keyboard and screen-reader behaviour for free.
 * `indeterminate` exists only as a DOM property, so it is set from an effect; the
 * browser then reports the box as "mixed" to assistive tech, which is all a table's
 * select-all needs. Label-led rows go through `CheckRow`; a bare cell checkbox uses
 * this with an `aria-label`.
 */
export type CheckboxProps = InputHTMLAttributes<HTMLInputElement> & { indeterminate?: boolean };

export function Checkbox({ className, indeterminate = false, ...props }: CheckboxProps) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return <input ref={ref} type="checkbox" className={cn("flex-none", className)} {...props} />;
}
