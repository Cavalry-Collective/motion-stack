import { Download } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/atoms/Button";
import { HelpText } from "@/components/atoms/HelpText";
import { Inset } from "@/components/atoms/Inset";
import { Banner } from "@/components/molecules/Banner";
import { CheckRow } from "@/components/molecules/CheckRow";
import { CopyButton } from "@/components/molecules/CopyButton";
import { t } from "@/i18n";
import { cn } from "@/lib/cn";
import { useUnloadWarning } from "@/lib/navigation";

const DOWNLOAD_NAME = "lora-studio-recovery-codes.txt";

/** The copy and download buttons press in under the pointer. */
const PRESS = [
  "[&_button]:transition-[color,background-color,border-color,scale]",
  "[&_button]:duration-(--duration-fast) [&_button]:ease-(--ease-standard) [&_button:active]:scale-[0.97]",
].join(" ");

/**
 * Ten one-time recovery codes, shown once (specs/013-two-factor-sign-in). Continue
 * stays disabled until the owner says they saved them, because the server keeps only
 * hashes and cannot show them again. Until then the page says so, and a reload or a
 * closed tab gets the browser's leave prompt.
 */
export function RecoveryCodes({
  codes,
  continueLabel,
  onContinue,
  inWideCard = false,
}: {
  codes: string[];
  continueLabel: string;
  onContinue: () => void;
  /**
   * In a wide Settings card the codes keep a narrow column and Continue sits right-aligned
   * at its normal width; the narrow sign-in and setup cards keep a full-width button.
   */
  inWideCard?: boolean;
}) {
  const [saved, setSaved] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  // Each copy or download flashes the codes; the first one also points at the tick box.
  const [takenCount, setTakenCount] = useState(0);
  const [nudged, setNudged] = useState(false);
  useUnloadWarning(!saved);
  const text = `${t("two_factor.download_heading")}\n\n${codes.join("\n")}\n`;

  function codesTaken() {
    setTakenCount((count) => count + 1);
    if (!saved) setNudged(true);
  }

  function download() {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = DOWNLOAD_NAME;
    link.click();
    URL.revokeObjectURL(url);
    codesTaken();
  }

  return (
    <div className="grid gap-3">
      {/* The notice stays once the codes are saved and turns into a done note, so the
          tick box and Continue never move under the pointer. Both texts share one cell,
          so the box keeps the taller one's height. */}
      <Banner intent={saved ? "success" : "warn"} role="status" className="font-medium">
        <span className="grid">
          <span className={cn("col-start-1 row-start-1", saved && "invisible")} aria-hidden={saved || undefined}>
            {t("two_factor.recovery_notice")}
          </span>
          <span className={cn("col-start-1 row-start-1", !saved && "invisible")} aria-hidden={!saved || undefined}>
            {t("two_factor.recovery_saved_notice")}
          </span>
        </span>
      </Banner>
      <Inset className={cn("relative", inWideCard && "w-full max-w-[28rem]")}>
        {takenCount > 0 ? (
          <span
            key={takenCount}
            aria-hidden
            data-testid="codes-taken-flash"
            className="pointer-events-none absolute inset-[0px] rounded-[inherit] shadow-[inset_0_0_0_2px_var(--border-strong)] animate-codes-taken motion-reduce:hidden"
          />
        ) : null}
        <ul className="m-0 grid list-none grid-cols-2 gap-x-4 gap-y-1 p-0 font-mono text-200" aria-label={t("two_factor.recovery_list_label")}>
          {codes.map((code) => (
            <li key={code}>{code}</li>
          ))}
        </ul>
      </Inset>
      <div className={cn("flex flex-wrap gap-2", PRESS)}>
        <CopyButton
          text={codes.join("\n")}
          label={t("two_factor.copy_codes")}
          copiedLabel={t("two_factor.copied")}
          onError={() => setCopyFailed(true)}
          onCopied={() => {
            setCopyFailed(false);
            codesTaken();
          }}
        />
        <Button size="sm" onClick={download}>
          <Download aria-hidden className="size-(--icon-size-xs)" />
          {t("two_factor.download_codes")}
        </Button>
      </div>
      {copyFailed ? <HelpText>{t("two_factor.copy_failed")}</HelpText> : null}
      <div className="relative justify-self-start">
        {nudged ? (
          <span
            aria-hidden
            data-testid="saved-codes-nudge"
            className="pointer-events-none absolute inset-[0px] rounded-2 outline-2 outline-offset-[6px] outline-ring animate-save-nudge motion-reduce:hidden"
          />
        ) : null}
        <CheckRow label={t("two_factor.saved_codes")} checked={saved} onChange={(event) => setSaved(event.target.checked)} />
      </div>
      <Button
        variant="primary"
        block={!inWideCard}
        className={inWideCard ? "justify-self-end" : undefined}
        disabled={!saved}
        onClick={onContinue}
      >
        {continueLabel}
      </Button>
    </div>
  );
}
