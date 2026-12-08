import { useState } from "react";

import { Button } from "@/components/atoms/Button";
import { LoraTable } from "@/components/organisms/home/LoraTable";
import { Page, PageHeader } from "@/components/templates/Page";
import { t } from "@/i18n";
import { Link } from "@/lib/navigation";
import { routes } from "@/lib/routes";

/**
 * Home (specs/010-redesign US5): every LoRA, and New LoRA. With no LoRAs yet the empty
 * state carries New LoRA, so the header drops its copy to leave one next step.
 */
export function WorkflowsPage() {
  const [firstRun, setFirstRun] = useState(false);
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
      <LoraTable onFirstRunChange={setFirstRun} />
    </Page>
  );
}
