import { useEffect, useState } from "react";

import { Check, Copy } from "lucide-react";

import { Button } from "@/components/atoms/Button";
import type { ButtonProps } from "@/components/atoms/Button";

/** How long the button says it worked before it reads as a copy button again. */
const CONFIRM_MS = 2000;

/**
 * Copies `text` to the clipboard and says so on the button itself (specs/010-redesign US4
 * scenario 4). A browser that refuses the clipboard reports through `onError`, so the
 * caller can tell the user to copy by hand, and a later copy that works through
 * `onCopied`.
 */
export function CopyButton({
  text,
  label,
  copiedLabel,
  accessibleLabel,
  onError,
  onCopied,
  size = "sm",
  variant,
  disabled,
}: {
  text: string;
  label: string;
  copiedLabel: string;
  /** The button's name when the visible label is not specific enough ("Copy Title"). */
  accessibleLabel?: string;
  onError?: (cause: unknown) => void;
  /** Lets the caller clear a copy failure it is showing once a copy works. */
  onCopied?: () => void;
  size?: ButtonProps["size"];
  variant?: ButtonProps["variant"];
  disabled?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      onCopied?.();
    } catch (cause) {
      onError?.(cause);
    }
  }

  const Icon = copied ? Check : Copy;
  return (
    <Button
      size={size}
      variant={variant}
      disabled={disabled}
      aria-label={accessibleLabel}
      onClick={() => void copy()}
    >
      <Icon aria-hidden className="size-(--icon-size-xs)" />
      <span aria-live="polite">{copied ? copiedLabel : label}</span>
    </Button>
  );
}
