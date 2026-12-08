import { useEffect } from "react";
import { useRouteError } from "react-router";
import { TriangleAlert } from "lucide-react";

import { Button } from "@/components/atoms/Button";
import { StatusPage } from "@/components/templates/StatusPage";
import { t } from "@/i18n";
import { Link } from "@/lib/navigation";
import { errorCorrelationId } from "@/lib/error-message";
import { reportError } from "@/lib/error-monitoring";
import { routes } from "@/lib/routes";

/**
 * The router's error boundary — the Error & status archetype for any screen that
 * throws during render. It shows what the user can do (retry, or leave for a screen
 * that works) and quotes the correlation id so a failure can be reported
 * ("Cross-app conventions"). Reloading rather than a soft reset because the boundary
 * has already torn the tree down.
 */
export function RouteErrorPage() {
  const error = useRouteError();
  const correlationId = errorCorrelationId(error);

  useEffect(() => {
    // The stack never reaches the user; it belongs in the console/telemetry.
    console.error(error);
    reportError(error, correlationId);
  }, [error, correlationId]);

  return (
    <StatusPage
      icon={TriangleAlert}
      title={t("error.page_title")}
      description={t("error.page_body")}
      action={
        <Button variant="primary" onClick={() => window.location.reload()}>
          {t("error.retry")}
        </Button>
      }
      secondaryAction={
        <Button asChild variant="secondary">
          <Link href={routes.workflows()}>{t("notfound.back")}</Link>
        </Button>
      }
      footnote={correlationId ? t("error.reference", { id: correlationId }) : null}
    />
  );
}
