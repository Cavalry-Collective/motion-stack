import { Banner } from "@/components/molecules/Banner";
import { formatList, t } from "@/i18n";
import { missingServices, useConnections } from "@/lib/use-connections";
import { Link } from "@/lib/navigation";
import { routes } from "@/lib/routes";
import { providerLabel } from "@/lib/workflow-labels";

/** Home's warning while a service the studio needs has no key, with a link to set it up. */
export function ConnectionsNotice() {
  const missing = missingServices(useConnections());
  if (missing.length === 0) return null;
  return (
    <Banner role="status" intent="warn" className="mb-4 items-center">
      <p className="m-0 grow">
        {t("connect.home_notice", { services: formatList(missing.map(providerLabel)) })}
      </p>
      <Link href={routes.settings("connections", { platform: missing[0], from: routes.workflows() })}>
        {t("connect.home_link")}
      </Link>
    </Banner>
  );
}
