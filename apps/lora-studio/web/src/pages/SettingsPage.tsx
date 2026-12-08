import { SettingsBackLink } from "@/components/organisms/settings/SettingsBackLink";
import { SettingsForm } from "@/components/organisms/settings/SettingsForm";
import { Page, PageHeader } from "@/components/templates/Page";
import { t } from "@/i18n";

export function SettingsPage() {
  return (
    <Page>
      <SettingsBackLink />
      <PageHeader title={t("screen.settings")} />
      <SettingsForm />
    </Page>
  );
}
