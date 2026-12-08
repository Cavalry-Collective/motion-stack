import type { ReactNode } from "react";

import { ConfirmProvider } from "@/components/molecules/ConfirmDialog";
import { ToastProvider } from "@/components/molecules/Toast";
import { RecoverySignInNotice } from "@/components/organisms/auth/RecoverySignInNotice";
import { useSession } from "@/components/organisms/auth/SessionProvider";
import { Topbar } from "@/components/organisms/chrome/Topbar";
import { t } from "@/i18n";
import { JobsProvider } from "@/store/jobs";

/**
 * The one shared layout for every signed-in screen (apps/lora-studio/web/CLAUDE.md "Page
 * layout & design tokens"). Chrome-less routes — login — opt out by living outside
 * this layout's segment; everything else keeps the nav by default. The confirm
 * dialog rides here so every screen shares the one modal (never `window.confirm`),
 * and the toast stack so every screen shares one notification region.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const { state, recoverySignIn } = useSession();
  return (
    <ConfirmProvider>
      <JobsProvider enabled={state === "signed-in"}>
        <ToastProvider label={t("chrome.notifications")}>
          <div className="flex h-[100dvh] min-h-0 flex-col">
            <a
              href="#main"
              className={[
                "sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-toast",
                "focus:rounded-2 focus:bg-card focus:px-3 focus:py-2 focus:shadow-2",
              ].join(" ")}
            >
              {t("chrome.skip_to_content")}
            </a>
            <Topbar />
            <div className="min-h-0 flex-1 overflow-y-auto">
              {recoverySignIn ? (
                // Whichever screen the sign-in returned to, so it sits in the frame rather than in one page.
                <div className="mx-auto w-full max-w-content px-(--gutter-screen) pt-4">
                  <RecoverySignInNotice />
                </div>
              ) : null}
              {children}
            </div>
          </div>
        </ToastProvider>
      </JobsProvider>
    </ConfirmProvider>
  );
}
