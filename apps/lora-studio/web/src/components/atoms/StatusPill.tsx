import type { ReactNode } from "react";

/**
 * A short status ("Waiting", "Refining") laid over an image that is being worked on. The
 * scrim over light artwork is too pale for white text, so the words carry their own dark
 * pill, which inverts with the theme and reads at 4.5:1 either way.
 */
export function StatusPill({ children }: { children: ReactNode }) {
  return <span className="rounded-round bg-foreground/80 px-3 py-1 text-caption font-medium text-background">{children}</span>;
}
