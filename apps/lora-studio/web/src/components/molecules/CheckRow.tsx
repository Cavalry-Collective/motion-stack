import type { ReactNode } from "react";

import { Checkbox } from "@/components/atoms/Checkbox";
import type { CheckboxProps } from "@/components/atoms/Checkbox";
import { cn } from "@/lib/cn";

/**
 * design/app.css `.check-row` — a checkbox whose whole row is the label. On a touch
 * screen the row is a fingertip tall and the box larger, because a tick box often
 * gates the only way forward ("I saved these codes").
 */
export type CheckRowProps = CheckboxProps & { label: ReactNode };

export function CheckRow({ label, className, ...props }: CheckRowProps) {
  return (
    <label
      className={cn(
        "flex items-center gap-2 text-200 leading-tight",
        "pointer-coarse:min-h-(--touch-target-min) pointer-coarse:gap-3",
        className,
      )}
    >
      <Checkbox className="size-(--icon-size-sm) pointer-coarse:size-(--icon-size-md)" {...props} />
      <span>{label}</span>
    </label>
  );
}
