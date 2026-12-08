import { useState } from "react";

import { SetupBrand } from "@/components/organisms/auth/SetupBrand";
import { SetupFlow } from "@/components/organisms/auth/SetupFlow";
import { UtilityPage } from "@/components/templates/Page";
import { t } from "@/i18n";
import { useDocumentTitle } from "@/lib/use-document-title";

/** First-time setup, on the sign-in screen's frame (design/login.html). */
export function SetupPage() {
  useDocumentTitle(`${t("setup.page_title")} · ${t("app.name")}`);
  const [piecesSet, setPiecesSet] = useState(0);

  return (
    <UtilityPage align="top">
      <div className="grid w-full max-w-login gap-4">
        <SetupBrand piecesSet={piecesSet} />
        <SetupFlow onPiecesSet={setPiecesSet} />
        <p className="m-0 text-center text-caption text-muted-foreground">v{__APP_VERSION__}</p>
      </div>
    </UtilityPage>
  );
}
