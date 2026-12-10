import { useSession } from "@/components/organisms/auth/SessionProvider";

import { Brand } from "./Brand";
import { JobsIndicator } from "./JobsIndicator";
import { RunpodBalance } from "./RunpodBalance";
import { SettingsCog } from "./SettingsCog";
import { useSignOut } from "./use-sign-out";

/**
 * The app's persistent chrome (design/studio-redesign.html `.topbar`). Sticky, so it
 * reserves its own space through `--header-height`; pages never re-derive that
 * clearance. It carries the wordmark (home), the RunPod credit, one compact jobs control and the cog,
 * which opens Settings; worker health lives in Settings, not here.
 */
export function Topbar() {
  const { signOut, pending, failed, dismissError } = useSignOut();
  // The bar is drawn from the first paint, before the boot probe answers, so that a
  // signed-in reload doesn't start on a blank document. That puts two things on the
  // session: a probe that comes back signed-out is on its way to login, so the bar steps
  // aside rather than flashing the app's chrome; and the one part of the bar that calls
  // the API waits for a session to call with, since an unauthenticated poll would take
  // the shared 401 handler's full-document redirect (services/session-expiry.ts) out
  // from under the guard.
  const { state } = useSession();

  if (state === "signed-out") return null;

  return (
    <header
      className={[
        "sticky top-0 z-chrome flex min-h-(--header-height) flex-wrap items-center max-sm:flex-nowrap",
        "gap-x-3 gap-y-2 border-b border-border bg-card px-(--gutter-screen) py-2",
        // Named so a view transition between pages leaves the bar where it is.
        "[view-transition-name:chrome]",
      ].join(" ")}
    >
      <Brand />
      <div className="ml-auto flex min-w-[0px] items-center gap-3 text-caption text-muted-foreground">
        {state === "signed-in" ? <RunpodBalance /> : null}
        {state === "signed-in" ? <JobsIndicator /> : null}
        <SettingsCog
          onSignOut={signOut}
          signingOut={pending}
          signOutFailed={failed}
          onDismissSignOutError={dismissError}
        />
      </div>
    </header>
  );
}
