import { SignInFlow } from "@/components/organisms/auth/SignInFlow";
import { Brand } from "@/components/organisms/chrome/Brand";
import { UtilityPage } from "@/components/templates/Page";
import { t } from "@/i18n";
import { useSearchParams } from "@/lib/navigation";
import { RETURN_TO_PARAM, safeReturnTo } from "@/lib/routes";
import { useDocumentTitle } from "@/lib/use-document-title";

/**
 * The chrome-less auth screen (design/login.html): brand, one card, one action at a
 * time. `?next=` is read here rather than in the flow so the value is sanitised once,
 * before it can reach a router.
 */
export function LoginPage() {
  useDocumentTitle(`${t("login.page_title")} · ${t("app.name")}`);
  const requested = useSearchParams().get(RETURN_TO_PARAM);

  return (
    <UtilityPage align="top">
      <div className="grid w-full max-w-login gap-4">
        {/* Named so the mark glides to its place in the top bar after sign-in. */}
        <Brand asHeading className="[view-transition-name:brand]" />
        <SignInFlow returnTo={safeReturnTo(requested ?? undefined)} />
        <p className="m-0 text-center text-caption text-muted-foreground">v{__APP_VERSION__}</p>
      </div>
    </UtilityPage>
  );
}
