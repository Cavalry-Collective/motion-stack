import type { ReactNode } from "react";

import { Button } from "@/components/atoms/Button";
import { t } from "@/i18n";
import { cn } from "@/lib/cn";

import { Banner } from "./Banner";

/**
 * The shared failed-load state (apps/lora-studio/web/CLAUDE.md "Layering": "a failed data
 * load is an error state with a retry — never an empty state"). Mirrors the segment
 * `app/(app)/error.tsx` boundary's shape, for the data fetches that happen inside a
 * client component instead of Next's render-time error boundary (a rejected
 * `useEffect` fetch never reaches that boundary).
 *
 * A request that ran out of time arrives here like any other failure, with the
 * "taking longer than usual" copy from lib/error-message.ts; pass `onRetry` so the
 * user can ask again without reloading the page.
 */
export type ErrorStateProps = {
  title: ReactNode;
  correlationId?: string | null;
  onRetry?: () => void;
  /** A retry is in flight: the button spins and ignores repeat presses. */
  retrying?: boolean;
  className?: string;
};

export function ErrorState({ title, correlationId, onRetry, retrying = false, className }: ErrorStateProps) {
  return (
    // An alert, so a failure that appears after an action is announced, not only seen.
    <Banner role="alert" intent="bad" className={cn("items-center", className)}>
      <div className="grid gap-1">
        <p className="m-0">{title}</p>
        {correlationId ? (
          <p className="m-0 font-mono text-caption text-muted-foreground">
            {t("error.reference", { id: correlationId })}
          </p>
        ) : null}
      </div>
      {onRetry ? (
        <Button className="ml-auto" busy={retrying} onClick={onRetry}>
          {t("error.retry")}
        </Button>
      ) : null}
    </Banner>
  );
}
