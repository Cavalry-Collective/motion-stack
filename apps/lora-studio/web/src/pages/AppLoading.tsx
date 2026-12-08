import { SkeletonLine } from "@/components/atoms/Skeleton";
import { Page } from "@/components/templates/Page";
import { t } from "@/i18n";

/**
 * The boot state, rendered while the session probe is outstanding
 * (`SessionProvider`). Deliberately just rows: this runs before the app knows whether
 * it is showing a screen at all — the probe may answer 401 and send the user to
 * login — so there is no page title to hold space for, and a heading-shaped bar would
 * be inventing one. Only what is genuinely still due gets a skeleton
 * (design-guide.html → View states → Loading).
 */
const PLACEHOLDER_ROWS = 6;

export function AppLoading() {
  return (
    <Page>
      <span className="sr-only" role="status">
        {t("state.loading")}
      </span>
      <div className="grid gap-2">
        {Array.from({ length: PLACEHOLDER_ROWS }, (_, row) => (
          <SkeletonLine key={row} />
        ))}
      </div>
    </Page>
  );
}
