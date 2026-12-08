import { Check } from "lucide-react";

import { cn } from "@/lib/cn";

/**
 * An in-place confirmation in Settings ("Changes saved", "Password changed", "New phone
 * linked"): the line rises into place and its tick pops in once, when the confirmation
 * mounts, so the moment of saving is easy to see. The words and colour carry the meaning,
 * so reduced motion shows both at once.
 */
export const confirmationClassName = "animate-layer-in motion-reduce:animate-none";

export function ConfirmationTick({ className }: { className?: string }) {
  return (
    <Check
      aria-hidden
      className={cn("size-(--icon-size-sm) flex-none animate-saved-tick motion-reduce:animate-none", className)}
    />
  );
}
