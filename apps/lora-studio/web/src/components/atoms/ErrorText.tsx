import type { HTMLAttributes } from "react";

import { cn } from "@/lib/cn";

/**
 * design/app.css `.error-text`. Rendered in a live region so a validation failure
 * that appears after render is announced, not just coloured (apps/lora-studio/web/CLAUDE.md
 * "Accessibility baseline").
 */
export function ErrorText({ className, role = "alert", ...props }: HTMLAttributes<HTMLParagraphElement>) {
  return <p role={role} className={cn("m-0 text-caption text-destructive", className)} {...props} />;
}
