import { Settings } from "lucide-react";

import { Button } from "@/components/atoms/Button";
import { MenuItem, MenuPop, MenuSeparator } from "@/components/molecules/MenuPop";
import { t } from "@/i18n";
import { Link } from "@/lib/navigation";
import { routes } from "@/lib/routes";

/**
 * The topbar's account menu: Settings (the header carries no other way there) and
 * signing out. Theme and language live in Settings → Appearance (specs/010-redesign
 * FR-027).
 *
 * Sign out lives here rather than beside it (specs/006 Decisions) so the header gains no
 * net control: the cog replaces a top-level button rather than sitting next to one.
 */
export function SettingsCog({
  onSignOut,
  signingOut,
  signOutFailed = false,
  onDismissSignOutError,
}: {
  onSignOut: () => void;
  signingOut: boolean;
  /** The last sign-out failed; the menu says so under Sign out. */
  signOutFailed?: boolean;
  onDismissSignOutError?: () => void;
}) {
  return (
    <MenuPop
      trigger={
        <Button
          variant="ghost"
          size="sm"
          aria-label={t("chrome.display_settings")}
          // The menu hands focus back here as it closes, which is when an old failure
          // stops being news.
          onFocus={signOutFailed ? onDismissSignOutError : undefined}
        >
          <Settings aria-hidden className="size-(--icon-size-sm)" />
        </Button>
      }
    >
      <MenuItem asChild>
        <Link href={routes.settings()}>{t("chrome.open_settings")}</Link>
      </MenuItem>
      <MenuSeparator />
      {/* The menu stays open until the app leaves, so "Signing out…" is seen rather than
          hidden in a closed menu while the server answers. Muted while it waits: it is
          progress, not a warning. */}
      <MenuItem
        destructive={!signingOut}
        disabled={signingOut}
        className={signingOut ? "text-muted-foreground" : undefined}
        onSelect={(event) => {
          event.preventDefault();
          onSignOut();
        }}
      >
        {signingOut ? t("chrome.signing_out") : t("chrome.sign_out")}
      </MenuItem>
      {/* In the menu the user pressed, under the item that failed. Narrow, so it wraps
          rather than widening the menu. */}
      {signOutFailed ? (
        <p role="alert" className="m-0 max-w-(--menu-pop-min-width) px-2 pb-2 text-caption leading-tight text-destructive">
          {t("chrome.sign_out_error")}
        </p>
      ) : null}
    </MenuPop>
  );
}
