import { Button } from "@/components/atoms/Button";
import { t } from "@/i18n";
import type { ConnectionService } from "@/lib/use-connections";
import { Link, usePathname } from "@/lib/navigation";
import { routes } from "@/lib/routes";
import { providerLabel } from "@/lib/workflow-labels";

/**
 * Stands in for a stage's main action while the service it needs has no key. It opens
 * that service in Settings → Connections, and Settings' back link returns here.
 */
export function ConnectAction({ service }: { service: ConnectionService }) {
  const pathname = usePathname();
  return (
    <Button asChild variant="primary">
      <Link href={routes.settings("connections", { platform: service, from: pathname })}>
        {t("connect.action", { service: providerLabel(service) })}
      </Link>
    </Button>
  );
}
