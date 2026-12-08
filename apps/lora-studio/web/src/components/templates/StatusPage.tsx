import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/lib/cn";

import { Page } from "./Page";

/**
 * The Error & status archetype (design-guide.html → Screen archetypes → Error &
 * status): one centred column — status icon → heading → short explanation → recovery
 * action → optional secondary action, at narrow width.
 *
 * Distinct from `EmptyState` and `ErrorState`, which are *view states* that replace
 * the content of one zone while the page around them keeps working. This is the whole
 * page: the requested thing could not be shown at all, so there is no zone left to
 * preserve.
 */
export function StatusPage({
  icon: Icon,
  title,
  description,
  action,
  secondaryAction,
  footnote,
  className,
}: {
  /** A lucide icon. Decorative; the heading carries the meaning. */
  icon?: LucideIcon;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  secondaryAction?: ReactNode;
  /** Quiet trailing detail — the correlation id a user can quote in a report. */
  footnote?: ReactNode;
  className?: string;
}) {
  return (
    <Page width="narrow" className={cn("grid place-items-center", className)}>
      <div className="grid justify-items-center gap-3 py-6 text-center">
        {/* Sized in em so the icon matches the text-600 display step (40 px). */}
        {Icon ? <Icon aria-hidden strokeWidth={2} className="size-[1em] text-600 text-muted-foreground" /> : null}
        <h1 className="m-0 font-display text-500 leading-tight font-bold tracking-tight text-balance max-sm:text-400">
          {title}
        </h1>
        {description ? (
          <p className="m-0 max-w-(--measure) text-200 text-muted-foreground">{description}</p>
        ) : null}
        {action || secondaryAction ? (
          <div className="mt-2 flex flex-wrap justify-center gap-2">
            {action}
            {secondaryAction}
          </div>
        ) : null}
        {footnote ? <p className="m-0 font-mono text-caption text-muted-foreground">{footnote}</p> : null}
      </div>
    </Page>
  );
}
