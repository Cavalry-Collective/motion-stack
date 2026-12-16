import { MoreHorizontal } from "lucide-react";
import { useRef } from "react";

import { Button } from "@/components/atoms/Button";
import { MenuConfirm, MenuItem, MenuPop, MenuSeparator } from "@/components/molecules/MenuPop";
import { t } from "@/i18n";
import { Link } from "@/lib/navigation";

import type { Activity } from "./activity-model";
import { failedLabel } from "./activity-model";

/**
 * Every action on one LoRA, in one menu: Open, Rename, New LoRA from this subject, Stop or Retry
 * for its current job, and Stop and Delete each behind a confirmation that names the LoRA.
 */
export function LoraRowMenu({
  name,
  href,
  activity,
  busy,
  onRename,
  onDuplicate,
  onStop,
  onRetry,
  onDelete,
}: {
  name: string;
  href: string;
  activity: Activity | undefined;
  /** An action on this LoRA is in flight. The button stays focusable, so focus is not dropped. */
  busy: boolean;
  onRename: () => void;
  onDuplicate: () => void;
  onStop: () => void;
  onRetry: () => void;
  onDelete: () => void;
}) {
  // Rename starts when the menu hands focus back to this button, not when it is chosen.
  // With Enter the hand-back lands after the choice, so a field drawn earlier lost focus
  // to it, saved the unchanged name on blur and vanished.
  const renameChosen = useRef(false);
  return (
    <MenuPop
      trigger={
        <Button
          variant="ghost"
          size="sm"
          aria-label={t("home.menu_label", { name })}
          aria-disabled={busy || undefined}
          onFocus={() => {
            if (!renameChosen.current) return;
            renameChosen.current = false;
            onRename();
          }}
        >
          <MoreHorizontal aria-hidden className="size-(--icon-size-sm)" />
        </Button>
      }
    >
      <MenuItem asChild>
        <Link href={href}>{t("home.open")}</Link>
      </MenuItem>
      <MenuItem
        onSelect={() => {
          renameChosen.current = true;
        }}
      >
        {t("home.rename")}
      </MenuItem>
      <MenuItem onSelect={onDuplicate}>{t("home.duplicate")}</MenuItem>
      {activity?.kind === "running" ? (
        <StopItem name={name} jobType={activity.job.type} onStop={onStop} />
      ) : activity?.kind === "failed" && activity.job.rerunnable ? (
        <MenuItem onSelect={onRetry}>{t("home.retry")}</MenuItem>
      ) : null}
      <MenuSeparator />
      <MenuConfirm
        title={t("home.delete_confirm", { name })}
        confirmLabel={t("home.delete")}
        keepLabel={t("home.keep")}
        onConfirm={onDelete}
      >
        {t("home.delete")}
      </MenuConfirm>
    </MenuPop>
  );
}

/** Stopping throws away GPU work in progress, so it asks first, as Delete does. */
function StopItem({ name, jobType, onStop }: { name: string; jobType: string; onStop: () => void }) {
  const what = t(failedLabel(jobType)).toLowerCase();
  return (
    <MenuConfirm
      title={jobType === "train" ? t("home.stop_confirm_train", { name }) : t("home.stop_confirm", { what, name })}
      confirmLabel={t("home.stop", { what })}
      keepLabel={t("home.keep")}
      onConfirm={onStop}
    >
      {t("home.stop", { what })}
    </MenuConfirm>
  );
}
