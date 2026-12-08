import { Check } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";

import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { Input } from "@/components/atoms/Input";
import { ActionError } from "@/components/molecules/ActionError";
import { CheckRow } from "@/components/molecules/CheckRow";
import { Field } from "@/components/molecules/Field";
import { SectionHead } from "@/components/molecules/SectionHead";
import { t } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { useRouter } from "@/lib/navigation";
import { runViewTransition } from "@/lib/view-transition";
import { ApiError } from "@/services/api-error";
import { confirmSignInEnrolment, startSignInEnrolment, submitSignInCode } from "@/services/auth";

import { EnrolAuthenticator, SIGN_IN_EXPIRED } from "./EnrolAuthenticator";
import { LoginForm } from "./LoginForm";
import type { PasswordOutcome } from "./LoginForm";
import { RecoveryCodes } from "./RecoveryCodes";
import { secondFactorErrorKey } from "./second-factor-errors";
import type { SecondFactorErrorKey } from "./second-factor-errors";
import { useSession } from "./SessionProvider";
import type { RecoverySignIn } from "./SessionProvider";

type Step =
  | { name: "password"; notice?: MessageKey }
  | { name: "code" }
  | { name: "enrol" }
  | { name: "recovery-codes"; codes: string[] };

const TITLE_KEY: Record<Step["name"], MessageKey | null> = {
  password: null,
  code: "two_factor.code_title",
  enrol: "two_factor.enrol_title",
  "recovery-codes": "two_factor.recovery_title",
};

/**
 * Sign-in, two steps (specs/013-two-factor-sign-in): the password, then a code from the
 * authenticator. An account with no authenticator yet enrols one instead and leaves
 * with its recovery codes. A reload between the steps resumes at the second, because
 * the session check says where the visitor stands.
 */
export function SignInFlow({ returnTo }: { returnTo: string }) {
  const router = useRouter();
  const { state, markSignedIn } = useSession();
  const [step, setStepNow] = useState<Step>({ name: "password" });
  // The old step lifts away and the new one settles in (styles/globals.css, auth-step).
  const setStep = useCallback((next: Step) => runViewTransition(() => setStepNow(next)), []);
  // The password form shows while the check runs; a check that answers "between the
  // steps" moves on, once, unless the user has already started over.
  const resumed = useRef(false);
  useEffect(() => {
    if (resumed.current || (state !== "code-required" && state !== "enrolment-required")) return;
    resumed.current = true;
    setStepNow((current) =>
      current.name === "password" && !current.notice ? (state === "code-required" ? { name: "code" } : { name: "enrol" }) : current,
    );
  }, [state]);

  const enter = useCallback(
    (recovery?: RecoverySignIn) => {
      // The guard decided before these cookies existed, so it is told the answer changed
      // rather than left to bounce the user back here.
      markSignedIn(recovery);
      // The mark glides from the card to the top bar (styles/globals.css).
      router.replace(returnTo, { viewTransition: true });
    },
    [markSignedIn, router, returnTo],
  );
  const expired = useCallback(() => setStep({ name: "password", notice: "two_factor.sign_in_expired" }), [setStep]);

  function handlePassword(outcome: PasswordOutcome) {
    if (outcome === "signed-in") enter();
    else setStep(outcome === "code-required" ? { name: "code" } : { name: "enrol" });
  }

  const titleKey = TITLE_KEY[step.name];
  // The code and enrolment steps follow the password, and browser Back would leave the
  // app, so they show the password as done and offer the way back to it.
  const secondStep = step.name === "code" || step.name === "enrol";
  return (
    <Card padding="lg" className="grid gap-3 [view-transition-name:auth-card]">
      {secondStep ? <PasswordAccepted onChange={() => setStep({ name: "password" })} /> : null}
      <div className="grid gap-3 [view-transition-name:auth-step]">
        {titleKey ? <SectionHead as="h2" title={t(titleKey)} /> : null}
        {step.name === "password" ? <LoginForm onAccepted={handlePassword} notice={step.notice} /> : null}
        {step.name === "code" ? <CodeForm onSignedIn={enter} onExpired={expired} /> : null}
        {step.name === "enrol" ? (
          <EnrolAuthenticator
            start={startSignInEnrolment}
            confirm={confirmSignInEnrolment}
            onEnrolled={(codes) => setStep({ name: "recovery-codes", codes })}
            onExpired={expired}
          />
        ) : null}
        {step.name === "recovery-codes" ? (
          <RecoveryCodes codes={step.codes} continueLabel={t("two_factor.continue_to_app")} onContinue={() => enter()} />
        ) : null}
      </div>
    </Card>
  );
}

/**
 * The password step, folded into one done line once accepted. It shares a transition
 * name with the password form, so the form shrinks into it.
 */
function PasswordAccepted({ onChange }: { onChange: () => void }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-2 bg-muted px-3 py-2 text-200 [view-transition-name:auth-password]">
      <span className="inline-flex items-center gap-2 text-foreground">
        <Check aria-hidden className="size-(--icon-size-sm) flex-none" />
        {t("two_factor.password_accepted")}
      </span>
      <Button variant="link" size="inline" className="text-200" onClick={onChange}>
        {t("two_factor.change_password")}
      </Button>
    </div>
  );
}

type CodeErrorKey = "two_factor.code_required" | SecondFactorErrorKey;

/** What the code field takes: the authenticator's digits, or a recovery code. */
type CodeMode = "app" | "recovery";

/**
 * The second step: a 6-digit code, or a recovery code behind a link, and whether to
 * trust this device. The app code gets a phone's number pad; a recovery code has
 * letters, so it gets the full keyboard. The server takes either.
 */
function CodeForm({
  onSignedIn,
  onExpired,
}: {
  onSignedIn: (recovery?: RecoverySignIn) => void;
  onExpired: () => void;
}) {
  const [mode, setMode] = useState<CodeMode>("app");
  const [code, setCode] = useState("");
  const [trustDevice, setTrustDevice] = useState(false);
  const [errorKey, setErrorKey] = useState<CodeErrorKey | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState(false);
  const codeRef = useRef<HTMLInputElement>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (code.trim() === "") {
      setErrorKey("two_factor.code_required");
      codeRef.current?.focus();
      return;
    }
    setPending(true);
    setError(null);
    try {
      const outcome = await submitSignInCode(code, trustDevice);
      onSignedIn(outcome.usedRecoveryCode ? { recoveryCodesLeft: outcome.recoveryCodesLeft } : undefined);
    } catch (cause) {
      setPending(false);
      if (cause instanceof ApiError && cause.code === SIGN_IN_EXPIRED) return onExpired();
      const fieldErrorKey = secondFactorErrorKey(cause);
      if (fieldErrorKey) {
        setErrorKey(fieldErrorKey);
        codeRef.current?.focus();
        codeRef.current?.select();
        return;
      }
      setError(cause);
    }
  }

  function switchMode(next: CodeMode) {
    setMode(next);
    setCode("");
    setErrorKey(null);
    setError(null);
    codeRef.current?.focus();
  }

  const recovery = mode === "recovery";
  return (
    <form className="grid gap-3" onSubmit={handleSubmit} noValidate>
      <Field
        label={recovery ? t("two_factor.recovery_code_label") : t("two_factor.code_label_app")}
        hint={
          recovery ? (
            <Button variant="link" size="inline" onClick={() => switchMode("app")}>
              {t("two_factor.use_authenticator")}
            </Button>
          ) : (
            <>
              {t("two_factor.lost_phone")}{" "}
              <Button variant="link" size="inline" onClick={() => switchMode("recovery")}>
                {t("two_factor.use_recovery_code")}
              </Button>
            </>
          )
        }
        error={errorKey ? t(errorKey) : undefined}
      >
        <Input
          ref={codeRef}
          // The next thing to do on a screen that shows nothing else.
          // eslint-disable-next-line jsx-a11y/no-autofocus
          autoFocus
          {...(recovery
            ? { autoComplete: "off", maxLength: 32 }
            : ({ autoComplete: "one-time-code", inputMode: "numeric", pattern: "[0-9]*", maxLength: 7 } as const))}
          invalid={errorKey !== null}
          value={code}
          onChange={(event) => {
            setCode(event.target.value);
            setErrorKey(null);
            setError(null);
          }}
        />
      </Field>
      <CheckRow
        label={t("two_factor.trust_device")}
        checked={trustDevice}
        onChange={(event) => setTrustDevice(event.target.checked)}
      />
      <Button type="submit" variant="primary" block busy={pending}>
        {pending ? t("login.submitting") : t("two_factor.verify")}
      </Button>
      {error ? <ActionError error={error} fallbackKey="error.unexpected" /> : null}
    </form>
  );
}
