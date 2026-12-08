import type { InputHTMLAttributes } from "react";

import { cn } from "@/lib/cn";

/**
 * A radio button drawn in the studio's style over the native input. Keeping the native
 * input keeps the browser's radio-group arrow keys and form behaviour; only its look is
 * replaced. The browser's own dot painted black in light mode, a white glare in dark
 * mode, and a locked chosen option as a grey blob that read as unchosen.
 *
 * A chosen option takes the foreground colour, never the primary red (FR-030). Locked,
 * the chosen dot stays visible in the disabled colour. The dot grows in when picked.
 */
export type RadioProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type">;

export function Radio({ className, ...props }: RadioProps) {
  return (
    <input
      type="radio"
      className={cn(
        "m-[0px] grid size-(--icon-size-md) shrink-0 cursor-pointer appearance-none place-items-center",
        "rounded-round border border-border-strong bg-card",
        "checked:border-2 checked:border-foreground",
        "before:size-1/2 before:scale-0 before:rounded-round before:bg-foreground before:content-['']",
        "before:transition-[scale] before:duration-(--duration-fast) before:ease-decelerate checked:before:scale-100",
        "disabled:cursor-not-allowed disabled:border-border disabled:checked:border-foreground-disabled",
        "disabled:before:bg-foreground-disabled",
        className,
      )}
      {...props}
    />
  );
}
