import { useCallback, useRef, useState } from "react";
import type { FormEvent } from "react";

import { Badge } from "@/components/atoms/Badge";
import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { ConfirmationTick, confirmationClassName } from "@/components/atoms/ConfirmationTick";
import { HelpText } from "@/components/atoms/HelpText";
import { Input } from "@/components/atoms/Input";
import { SkeletonLine } from "@/components/atoms/Skeleton";
import { ActionError } from "@/components/molecules/ActionError";
import { ErrorState } from "@/components/molecules/ErrorState";
import { Field } from "@/components/molecules/Field";
import { SectionHead } from "@/components/molecules/SectionHead";
import { EnrolAuthenticator } from "@/components/organisms/auth/EnrolAuthenticator";
import { RecoveryCodes } from "@/components/organisms/auth/RecoveryCodes";
import { secondFactorErrorKey } from "@/components/organisms/auth/second-factor-errors";
import type { SecondFactorErrorKey } from "@/components/organisms/auth/second-factor-errors";
import { t, tCount } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { cn } from "@/lib/cn";
import { errorCorrelationId, errorMessage } from "@/lib/error-message";
import { useResource } from "@/lib/use-resource";
import { ApiError } from "@/services/api-error";
import {
  confirmReEnrolment,
  getTwoFactorStatus,
  regenerateRecoveryCodes,
  startReEnrolment,
} from "@/services/auth";
import type { Enrolment, Reauthentication } from "@/services/auth";

type Action = "move" | "codes";
type Mode =
  | { name: "idle"; finished?: Action }
  | { name: "reauthenticate"; action: Action }
  | { name: "enrol"; enrolment: Enrolment }
  | { name: "recovery-codes"; action: Action; codes: string[] };

/** At or below this many recovery codes left, the card warns before the owner runs out. */
const LOW_RECOVERY_CODES = 2;

const FINISHED_KEY: Record<Action, MessageKey> = {
  move: "two_factor.move_done",
  codes: "two_factor.codes_done",
};

/**
 * Settings → Access: two-step sign-in is always on, so this shows its state and offers
 * the two changes the owner can make (specs/013-two-factor-sign-in US5). Both ask for
 * the password and a current code first, and both sign out every other device.
 */
export function TwoFactorSection() {
  const loadStatus = useCallback(() => getTwoFactorStatus(), []);
  const { status, data, error, isRefreshing, reload } = useResource(loadStatus);
  const [mode, setMode] = useState<Mode>({ name: "idle" });
  const done = (action: Action) => {
    setMode({ name: "idle", finished: action });
    reload();
  };

  return (
    <Card className="grid gap-4">
      <SectionHead
        as="h2"
        title={t("two_factor.settings_title")}
        trail={<Badge intent="ok">{t("two_factor.on")}</Badge>}
      />

      {mode.name === "idle" ? (
        status === "error" ? (
          <ErrorState
            title={errorMessage(error, "two_factor.status_error")}
            correlationId={errorCorrelationId(error)}
            onRetry={reload}
            retrying={isRefreshing}
          />
        ) : (
          <>
            {mode.finished ? (
              <Badge intent="ok" role="status" className={cn("justify-self-start", confirmationClassName)}>
                <ConfirmationTick className="size-(--icon-size-xs)" />
                {t(FINISHED_KEY[mode.finished])}
              </Badge>
            ) : null}
            {data ? <RecoveryCodesLeft count={data.recoveryCodesLeft} /> : <SkeletonLine className="w-[16rem]" />}
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => setMode({ name: "reauthenticate", action: "move" })}>
                {t("two_factor.move_phone")}
              </Button>
              <Button onClick={() => setMode({ name: "reauthenticate", action: "codes" })}>
                {t("two_factor.new_codes")}
              </Button>
            </div>
          </>
        )
      ) : null}

      {mode.name === "reauthenticate" ? (
        <ReauthenticateForm
          action={mode.action}
          onCancel={() => setMode({ name: "idle" })}
          onPassed={(next) => setMode(next)}
        />
      ) : null}

      {mode.name === "enrol" ? (
        // Cancel is safe: starting only stored a pending key, and the current phone keeps
        // working until a code from the new one is confirmed.
        <EnrolAuthenticator
          start={() => Promise.resolve(mode.enrolment)}
          confirm={confirmReEnrolment}
          onEnrolled={(codes) => setMode({ name: "recovery-codes", action: "move", codes })}
          onCancel={() => setMode({ name: "idle" })}
        />
      ) : null}

      {mode.name === "recovery-codes" ? (
        <RecoveryCodes
          codes={mode.codes}
          continueLabel={t("two_factor.done")}
          onContinue={() => done(mode.action)}
          inWideCard
        />
      ) : null}
    </Card>
  );
}

/** The plain count, or a warning once so few are left that losing the phone would lock the owner out. */
function RecoveryCodesLeft({ count }: { count: number }) {
  if (count > LOW_RECOVERY_CODES) return <p className="m-0 text-200">{t("two_factor.codes_left", { count })}</p>;
  return (
    <div className="grid justify-items-start gap-1">
      <Badge intent="warn">{count === 0 ? t("two_factor.codes_none") : tCount("two_factor.codes_low", count)}</Badge>
      <p className="m-0 text-200">{t("two_factor.codes_low_hint")}</p>
    </div>
  );
}

type FieldErrorKey =
  | Extract<MessageKey, "settings.current_password_rejected" | "two_factor.code_required" | "login.password_required">
  | SecondFactorErrorKey;

function ReauthenticateForm({
  action,
  onCancel,
  onPassed,
}: {
  action: Action;
  onCancel: () => void;
  onPassed: (next: Mode) => void;
}) {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [passwordErrorKey, setPasswordErrorKey] = useState<FieldErrorKey | null>(null);
  const [codeErrorKey, setCodeErrorKey] = useState<FieldErrorKey | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const missingPassword = password === "";
    const missingCode = code.trim() === "";
    setPasswordErrorKey(missingPassword ? "login.password_required" : null);
    setCodeErrorKey(missingCode ? "two_factor.code_required" : null);
    if (missingPassword) return passwordRef.current?.focus();
    if (missingCode) return codeRef.current?.focus();

    setPending(true);
    setError(null);
    const body: Reauthentication = { password, code };
    try {
      if (action === "move") onPassed({ name: "enrol", enrolment: await startReEnrolment(body) });
      else onPassed({ name: "recovery-codes", action, codes: await regenerateRecoveryCodes(body) });
    } catch (cause) {
      setPending(false);
      const codeError = secondFactorErrorKey(cause);
      if (cause instanceof ApiError && cause.code === "INVALID_PASSWORD") {
        setPasswordErrorKey("settings.current_password_rejected");
        passwordRef.current?.focus();
      } else if (codeError) {
        setCodeErrorKey(codeError);
        codeRef.current?.focus();
      } else setError(cause);
    }
  }

  return (
    <form ref={formRef} className="grid gap-3" onSubmit={handleSubmit} noValidate>
      <p className="m-0 text-200">{t(action === "move" ? "two_factor.move_intro" : "two_factor.new_codes_intro")}</p>
      <HelpText>{t("two_factor.signs_out_others")}</HelpText>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("settings.current_password_label")} error={passwordErrorKey ? t(passwordErrorKey) : undefined}>
          <Input
            ref={passwordRef}
            type="password"
            autoComplete="current-password"
            invalid={passwordErrorKey !== null}
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
              setPasswordErrorKey(null);
              setError(null);
            }}
          />
        </Field>
        <Field
          label={t("two_factor.code_label")}
          help={t("two_factor.code_help")}
          error={codeErrorKey ? t(codeErrorKey) : undefined}
        >
          <Input
            ref={codeRef}
            autoComplete="one-time-code"
            maxLength={32}
            invalid={codeErrorKey !== null}
            value={code}
            onChange={(event) => {
              setCode(event.target.value);
              setCodeErrorKey(null);
              setError(null);
            }}
          />
        </Field>
      </div>
      <div className="grid justify-items-end gap-1">
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={onCancel}>
            {t("two_factor.cancel")}
          </Button>
          <Button type="submit" variant="primary" busy={pending} reserveSpinner>
            {t(action === "move" ? "two_factor.show_new_qr" : "two_factor.get_new_codes")}
          </Button>
        </div>
        {error ? (
          <ActionError
            error={error}
            fallbackKey={action === "move" ? "two_factor.move_error" : "two_factor.codes_error"}
            onRetry={() => formRef.current?.requestSubmit()}
            align="end"
          />
        ) : null}
      </div>
    </form>
  );
}
