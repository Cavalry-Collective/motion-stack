import { useEffect, useState } from "react";

import { formatUsd, t } from "@/i18n";
import { cn } from "@/lib/cn";
import { getRunpodBalance } from "@/services/runpod";
import type { RunpodBalance as Balance } from "@/services/runpod";

const BILLING_URL = "https://www.console.runpod.io/user/billing";
const REFRESH_MS = 5 * 60_000;
// Below this a training run or a full dataset may not finish before RunPod stops the workers.
const LOW_BALANCE_USD = 5;

/**
 * The RunPod account's credit, linked to RunPod's billing page to top it up. A failed
 * read hides it: the bar should not shout about a figure that is only for reference.
 */
export function RunpodBalance() {
  const [balance, setBalance] = useState<Balance | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const load = () =>
      getRunpodBalance({ signal: controller.signal }).then(setBalance, () => {
        if (!controller.signal.aborted) setBalance(null);
      });
    void load();
    const timer = window.setInterval(load, REFRESH_MS);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, []);

  if (!balance) return null;
  const low = balance.balance < LOW_BALANCE_USD;

  return (
    <a
      href={BILLING_URL}
      target="_blank"
      rel="noreferrer"
      title={balance.spendPerHour > 0 ? t("balance.spend", { amount: formatUsd(balance.spendPerHour) }) : undefined}
      // Hidden on phones, where the bar has room only for the jobs control and the cog.
      className={cn(
        "whitespace-nowrap tabular-nums text-muted-foreground hover:text-link-hover max-sm:hidden",
        low && "text-destructive",
      )}
    >
      <span>{t("balance.label")} </span>
      {formatUsd(balance.balance)}
      {low ? ` · ${t("balance.low")}` : null}
    </a>
  );
}
