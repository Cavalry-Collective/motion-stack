import { X } from "lucide-react";

import { Button } from "@/components/atoms/Button";
import { Banner } from "@/components/molecules/Banner";
import { t, tCount } from "@/i18n";
import { Link } from "@/lib/navigation";
import { routes } from "@/lib/routes";

import { useSession } from "./SessionProvider";

/**
 * Shown on the first screen after a sign-in with a recovery code, until dismissed. The
 * owner probably lost their phone, so it says a code was spent, how many are left, and
 * links to moving two-step sign-in to a new phone. A banner rather than a toast, because
 * a toast fades before the link can be used.
 */
export function RecoverySignInNotice() {
  const { recoverySignIn, dismissRecoverySignIn } = useSession();
  if (!recoverySignIn) return null;

  return (
    <Banner intent="warn" role="status" className="items-center">
      <div className="grid min-w-[0px] flex-1 gap-1">
        <p className="m-0 font-medium">{t("two_factor.recovery_sign_in_title")}</p>
        <p className="m-0">
          {tCount("two_factor.recovery_sign_in_body", recoverySignIn.recoveryCodesLeft)}{" "}
          <Button asChild variant="link" size="inline" className="text-200 underline">
            <Link href={routes.settings("access")} onClick={dismissRecoverySignIn}>
              {t("two_factor.recovery_sign_in_link")}
            </Link>
          </Button>
        </p>
      </div>
      <Button variant="ghost" size="sm" aria-label={t("two_factor.recovery_sign_in_dismiss")} onClick={dismissRecoverySignIn}>
        <X aria-hidden className="size-(--icon-size-sm)" />
      </Button>
    </Banner>
  );
}
