import { useState } from "react";

import { Button } from "@/components/atoms/Button";
import { ConnectionsNotice } from "@/components/organisms/home/ConnectionsNotice";
import { LoraTable } from "@/components/organisms/home/LoraTable";
import { Page, PageHeader } from "@/components/templates/Page";
import { t } from "@/i18n";
import { Link } from "@/lib/navigation";
import { routes } from "@/lib/routes";
import { useDocumentTitle } from "@/lib/use-document-title";

/**
 * Home: every LoRA, and New LoRA. With no LoRAs yet the empty
 * state carries New LoRA, so the header drops its copy to leave one next step.
 */
export function WorkflowsPage() {
  const [firstRun, setFirstRun] = useState(false);
  useDocumentTitle(`${t("home.title")} · ${t("app.name")}`);
  return (
    <Page>
      <PageHeader
        title={t("home.title")}
        actions={
          firstRun ? undefined : (
            <Button asChild variant="primary">
              <Link href={routes.newLora()}>{t("home.new")}</Link>
            </Button>
          )
        }
      />
      <ConnectionsNotice />
      <LoraTable onFirstRunChange={setFirstRun} />
    </Page>
  );
}
