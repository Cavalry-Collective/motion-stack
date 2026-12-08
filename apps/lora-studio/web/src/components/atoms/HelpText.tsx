import type { HTMLAttributes } from "react";

import { cn } from "@/lib/cn";

/** design/app.css `.help` — the quiet line under a field. */
export function HelpText({ className, ...props }: HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn("m-0 text-caption text-muted-foreground", className)} {...props} />;
}
