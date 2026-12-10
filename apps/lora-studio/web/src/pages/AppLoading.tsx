import { Brand } from "@/components/organisms/chrome/Brand";
import { UtilityPage } from "@/components/templates/Page";
import { t } from "@/i18n";

/**
 * The boot state, shown while the session check is outstanding (`SessionProvider`).
 * It is the sign-in screen's frame with only the brand in it: most answers either
 * leave the brand where it is and add the sign-in card, or move it into the top bar.
 * A skeleton of the app frame would claim a screen the visitor may never see.
 */
export function AppLoading() {
  return (
    <UtilityPage align="top">
      <div className="grid w-full max-w-login gap-4">
        <Brand asHeading className="[view-transition-name:brand]" />
        <span className="sr-only" role="status">
          {t("state.loading")}
        </span>
      </div>
    </UtilityPage>
  );
}
