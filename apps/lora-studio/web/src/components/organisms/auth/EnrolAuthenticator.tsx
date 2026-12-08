import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";

import { Button } from "@/components/atoms/Button";
import { HelpText } from "@/components/atoms/HelpText";
import { Input } from "@/components/atoms/Input";
import { Inset } from "@/components/atoms/Inset";
import { SkeletonLine } from "@/components/atoms/Skeleton";
import { ActionError } from "@/components/molecules/ActionError";
import { CopyButton } from "@/components/molecules/CopyButton";
import { Field } from "@/components/molecules/Field";
import { t } from "@/i18n";
import { ApiError } from "@/services/api-error";
import type { Enrolment } from "@/services/auth";

/** The sign-in cookie lapsed between the password and this step. */
export const SIGN_IN_EXPIRED = "SIGN_IN_EXPIRED";

/**
 * Sets up an authenticator app: a QR code, the key to type by hand, and a code to
 * confirm (specs/013-two-factor-sign-in). Used at first sign-in, in first-time setup and
 * in Settings when moving to a new phone; the caller passes the two calls for its case.
 * It renders no card, so it can sit inside a sign-in card or a Settings card.
 */
export function EnrolAuthenticator({
  start,
  confirm,
  onEnrolled,
  onExpired,
  onCancel,
}: {
  start: () => Promise<Enrolment>;
  confirm: (code: string) => Promise<string[]>;
  onEnrolled: (recoveryCodes: string[]) => void;
  onExpired?: () => void;
  /**
   * Offers Cancel beside Confirm code, in a right-aligned row for a wide card. Only
   * Settings passes it: the narrow sign-in and setup cards keep a full-width button.
   */
  onCancel?: () => void;
}) {
  const [enrolment, setEnrolment] = useState<Enrolment | null>(null);
  const [startError, setStartError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const [code, setCode] = useState("");
  const [codeErrorKey, setCodeErrorKey] = useState<"two_factor.code_required" | "two_factor.invalid_code" | null>(null);
  const [confirmError, setConfirmError] = useState<unknown>(null);
  const [confirming, setConfirming] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const codeRef = useRef<HTMLInputElement>(null);
  // Each start issues a new key and replaces the pending one, so it runs once per
  // attempt: a second call (React's development double effect) would leave the QR code
  // showing a key the server no longer holds.
  const startedAttempt = useRef<number | null>(null);

  useEffect(() => {
    if (startedAttempt.current === attempt) return;
    startedAttempt.current = attempt;
    start().then(setEnrolment, (cause: unknown) => {
      if (cause instanceof ApiError && cause.code === SIGN_IN_EXPIRED && onExpired) onExpired();
      else setStartError(cause);
    });
  }, [attempt, start, onExpired]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (confirming) return;
    if (code.trim() === "") {
      setCodeErrorKey("two_factor.code_required");
      codeRef.current?.focus();
      return;
    }
    setConfirming(true);
    setConfirmError(null);
    try {
      onEnrolled(await confirm(code));
    } catch (cause) {
      setConfirming(false);
      if (cause instanceof ApiError && cause.code === SIGN_IN_EXPIRED && onExpired) onExpired();
      else if (cause instanceof ApiError && cause.code === "INVALID_CODE") {
        setCodeErrorKey("two_factor.invalid_code");
        codeRef.current?.focus();
      } else setConfirmError(cause);
    }
  }

  if (startError) {
    return (
      <ActionError
        error={startError}
        fallbackKey="two_factor.start_error"
        onRetry={() => {
          setStartError(null);
          setAttempt((count) => count + 1);
        }}
      />
    );
  }

  return (
    <form className="grid gap-3" onSubmit={handleSubmit} noValidate>
      {/* A phone cannot scan a QR code on its own screen, so a narrow touch screen gets a
          link that opens the authenticator app instead. */}
      <p className="m-0 text-200 pointer-coarse:max-sm:hidden">{t("two_factor.scan_instructions")}</p>
      <p className="m-0 hidden text-200 pointer-coarse:max-sm:block">{t("two_factor.phone_instructions")}</p>
      {enrolment ? (
        <Button asChild className="hidden justify-self-start pointer-coarse:max-sm:inline-flex">
          <a href={enrolment.otpauthUri}>{t("two_factor.add_to_app")}</a>
        </Button>
      ) : null}
      <div className="grid justify-items-center gap-3 pointer-coarse:max-sm:hidden">
        {enrolment ? (
          <img
            src={`data:image/svg+xml;utf8,${encodeURIComponent(enrolment.qrCodeSvg)}`}
            alt={t("two_factor.qr_alt")}
            className="size-[192px] rounded-1"
          />
        ) : (
          <SkeletonLine className="size-[192px]" />
        )}
      </div>
      <Inset className="grid gap-1">
        {/* A phone shows no QR code, so "Can't scan?" would point at nothing. */}
        <HelpText className="pointer-coarse:max-sm:hidden">{t("two_factor.manual_key_label")}</HelpText>
        <HelpText className="hidden pointer-coarse:max-sm:block">{t("two_factor.manual_key_label_phone")}</HelpText>
        <div className="flex flex-wrap items-center gap-2">
          {enrolment ? (
            <code className="font-mono text-200 break-all" data-testid="authenticator-key">
              {enrolment.secret.replace(/(.{4})/g, "$1 ").trim()}
            </code>
          ) : (
            <SkeletonLine className="w-[12rem]" />
          )}
          {enrolment ? (
            <CopyButton
              text={enrolment.secret}
              label={t("two_factor.copy_key")}
              copiedLabel={t("two_factor.copied")}
              onError={() => setCopyFailed(true)}
              onCopied={() => setCopyFailed(false)}
            />
          ) : null}
        </div>
        {copyFailed ? <HelpText>{t("two_factor.copy_failed")}</HelpText> : null}
      </Inset>
      <Field label={t("two_factor.new_code_label")} error={codeErrorKey ? t(codeErrorKey) : undefined}>
        <Input
          ref={codeRef}
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={7}
          invalid={codeErrorKey !== null}
          value={code}
          onChange={(event) => {
            setCode(event.target.value);
            setCodeErrorKey(null);
            setConfirmError(null);
          }}
        />
      </Field>
      {onCancel ? (
        // In a wide Settings card: a right-aligned row, as the step before it.
        <div className="grid justify-items-end gap-1">
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" onClick={onCancel}>
              {t("two_factor.cancel")}
            </Button>
            <Button type="submit" variant="primary" busy={confirming} reserveSpinner disabled={!enrolment}>
              {t("two_factor.confirm")}
            </Button>
          </div>
          {confirmError ? <ActionError error={confirmError} fallbackKey="two_factor.confirm_error" align="end" /> : null}
        </div>
      ) : (
        <>
          <Button type="submit" variant="primary" block busy={confirming} disabled={!enrolment}>
            {t("two_factor.confirm")}
          </Button>
          {confirmError ? <ActionError error={confirmError} fallbackKey="two_factor.confirm_error" /> : null}
        </>
      )}
    </form>
  );
}
