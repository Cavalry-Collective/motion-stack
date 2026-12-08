import { Button } from "@/components/atoms/Button";
import { ErrorText } from "@/components/atoms/ErrorText";
import { t } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { cn } from "@/lib/cn";
import { errorCorrelationId, errorMessage } from "@/lib/error-message";

/**
 * A failed action's message, placed next to the control that failed (under a header
 * button, beside Render, in a table row) instead of in a page-level banner the user
 * may have scrolled past. Announced as an alert, with Try again when the action can
 * be re-run as it was.
 *
 * Give it the caught error and a fallback that names the action ("Couldn't move on
 * to publishing."): lib/error-message.ts decides whether the server's own words or
 * the fallback reach the user. A fallback shown with `onRetry` does not end in "Try
 * again.", because the link right after it already says so. For a failed screen load, or a failure with
 * no control to sit beside, use `ErrorState`.
 */
export type ActionErrorProps = {
  error: unknown;
  fallbackKey: MessageKey;
  onRetry?: () => void;
  /** `end` right-aligns it under a right-aligned control, such as a page header action. */
  align?: "start" | "end";
  className?: string;
};

export function ActionError({ error, fallbackKey, onRetry, align = "start", className }: ActionErrorProps) {
  const correlationId = errorCorrelationId(error);

  return (
    <ErrorText
      className={cn(
        "flex flex-wrap items-baseline gap-x-2 gap-y-1",
        align === "end" ? "justify-end text-right" : "justify-start",
        className,
      )}
    >
      <span>{errorMessage(error, fallbackKey)}</span>
      {onRetry ? (
        <Button variant="link" size="inline" onClick={onRetry}>
          {t("error.retry")}
        </Button>
      ) : null}
      {correlationId ? (
        <span className="basis-full font-mono text-muted-foreground">
          {t("error.reference", { id: correlationId })}
        </span>
      ) : null}
    </ErrorText>
  );
}
