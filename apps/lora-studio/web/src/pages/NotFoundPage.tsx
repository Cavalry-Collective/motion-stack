import { FileQuestion } from "lucide-react";

import { Button } from "@/components/atoms/Button";
import { StatusPage } from "@/components/templates/StatusPage";
import { t } from "@/i18n";
import { Link } from "@/lib/navigation";
import { routes } from "@/lib/routes";

/**
 * The missing-resource state — the router's catch-all inside the app shell. The Error
 * & status archetype rather than an empty state: nothing about the requested page
 * could be shown, so there is no zone to preserve around it.
 */
export function NotFoundPage() {
  return (
    <StatusPage
      icon={FileQuestion}
      title={t("notfound.title")}
      description={t("notfound.body")}
      action={
        <Button asChild variant="primary">
          <Link href={routes.workflows()}>{t("notfound.back")}</Link>
        </Button>
      }
    />
  );
}
