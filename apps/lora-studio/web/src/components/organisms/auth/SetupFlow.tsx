import { useCallback, useRef, useState } from "react";
import type { FormEvent } from "react";

import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { HelpText } from "@/components/atoms/HelpText";
import { ActionError } from "@/components/molecules/ActionError";
import { SectionHead } from "@/components/molecules/SectionHead";
import { STACK_PIECE_COUNT } from "@/components/organisms/chrome/StackMark";
import { t } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { Link, useRouter } from "@/lib/navigation";
import { newPasswordErrors } from "@/lib/password-rules";
import { routes } from "@/lib/routes";
import { runViewTransition } from "@/lib/view-transition";
import { ApiError } from "@/services/api-error";
import { confirmSignInEnrolment, setUpPassword, startSignInEnrolment } from "@/services/auth";

import { EnrolAuthenticator } from "./EnrolAuthenticator";
import { NewPasswordFields } from "./NewPasswordFields";
import { RecoveryCodes } from "./RecoveryCodes";
import { useSession } from "./SessionProvider";

type Step =
  | { name: "password" }
  | { name: "enrol" }
  | { name: "recovery-codes"; codes: string[] }
  | { name: "already-done" };

/**
 * The three numbered steps; `already-done` has no number, since it asks for nothing.
 * `piecesSet` is how much of the Motion Stack mark stands at that step: each finished
 * step sets one bar, and opening the studio sets the last bar and the red block.
 */
const STEPS: Record<Step["name"], { number: number | null; titleKey: MessageKey; piecesSet: number }> = {
  password: { number: 1, titleKey: "setup.password_title", piecesSet: 0 },
  enrol: { number: 2, titleKey: "two_factor.enrol_title", piecesSet: 1 },
  "recovery-codes": { number: 3, titleKey: "two_factor.recovery_title", piecesSet: 2 },
  "already-done": { number: null, titleKey: "setup.already_done_title", piecesSet: STACK_PIECE_COUNT },
};

/**
 * How long the last pieces take to land: one piece's animation plus a stagger step
 * (styles/globals.css). Read from the tokens, so reduced motion, which zeroes them,
 * opens the studio at once.
 */
function landingTimeMs(): number {
  const style = getComputedStyle(document.documentElement);
  const milliseconds = (token: string) => Number.parseFloat(style.getPropertyValue(token)) || 0;
  return milliseconds("--duration-base") + milliseconds("--stagger-step");
}

/**
 * First-time setup (specs/013-two-factor-sign-in US2): the password, the authenticator,
 * then the recovery codes, and the studio opens. The first visitor wins; anyone after
 * is told the studio is already set up.
 */
export function SetupFlow({ onPiecesSet }: { onPiecesSet?: (piecesSet: number) => void }) {
  const router = useRouter();
  const { markSignedIn } = useSession();
  const [step, setStepNow] = useState<Step>({ name: "password" });
  const expired = useCallback(() => router.replace(routes.login()), [router]);
  const opening = useRef(false);
  const { number, titleKey } = STEPS[step.name];

  // The old step lifts away and the new one settles in (styles/globals.css, auth-step),
  // and the mark sets its next bar in the same frame.
  function setStep(next: Step) {
    runViewTransition(() => {
      setStepNow(next);
      onPiecesSet?.(STEPS[next.name].piecesSet);
    });
  }

  function openStudio() {
    if (opening.current) return;
    opening.current = true;
    onPiecesSet?.(STACK_PIECE_COUNT);
    // The guard leaves /setup as soon as the session says signed in, so that waits
    // until the red block has landed.
    setTimeout(() => {
      markSignedIn();
      router.replace(routes.workflows(), { viewTransition: true });
    }, landingTimeMs());
  }

  return (
    <Card padding="lg" className="grid gap-3 [view-transition-name:auth-card]">
      <div className="grid gap-3 [view-transition-name:auth-step]">
        <div className="grid gap-1">
          {number ? <HelpText>{t("setup.step", { step: number, total: 3 })}</HelpText> : null}
          <SectionHead as="h2" title={t(titleKey)} />
        </div>
        {step.name === "password" ? (
          <SetupPasswordForm
            onDone={() => setStep({ name: "enrol" })}
            onAlreadySetUp={() => setStep({ name: "already-done" })}
          />
        ) : null}
        {step.name === "already-done" ? (
          <div className="grid gap-3">
            <p className="m-0 text-200" role="alert">
              {t("setup.already_done")}
            </p>
            <Button asChild variant="primary" block>
              <Link href={routes.login()}>{t("login.submit")}</Link>
            </Button>
          </div>
        ) : null}
        {step.name === "enrol" ? (
          <EnrolAuthenticator
            start={startSignInEnrolment}
            confirm={confirmSignInEnrolment}
            onEnrolled={(codes) => setStep({ name: "recovery-codes", codes })}
            onExpired={expired}
          />
        ) : null}
        {step.name === "recovery-codes" ? (
          <RecoveryCodes
            codes={step.codes}
            continueLabel={t("two_factor.continue_to_app")}
            onContinue={openStudio}
          />
        ) : null}
      </div>
    </Card>
  );
}

function SetupPasswordForm({ onDone, onAlreadySetUp }: { onDone: () => void; onAlreadySetUp: () => void }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setSubmitted(true);
    const errors = newPasswordErrors(password, confirm);
    if (errors.next) return passwordRef.current?.focus();
    if (errors.confirm) return confirmRef.current?.focus();
    setPending(true);
    setError(null);
    try {
      await setUpPassword(password);
      onDone();
    } catch (cause) {
      setPending(false);
      if (cause instanceof ApiError && cause.code === "SETUP_ALREADY_DONE") onAlreadySetUp();
      else setError(cause);
    }
  }

  return (
    <form className="grid gap-3" onSubmit={handleSubmit} noValidate>
      <p className="m-0 text-200">{t("setup.password_intro")}</p>
      <NewPasswordFields
        next={password}
        confirm={confirm}
        onNextChange={(value) => {
          setPassword(value);
          setError(null);
        }}
        onConfirmChange={(value) => {
          setConfirm(value);
          setError(null);
        }}
        nextLabel={t("login.password_label")}
        confirmLabel={t("setup.confirm_password_label")}
        submitted={submitted}
        nextRef={passwordRef}
        confirmRef={confirmRef}
      />
      <Button type="submit" variant="primary" block busy={pending}>
        {pending ? t("setup.saving_password") : t("setup.save_password")}
      </Button>
      {error ? <ActionError error={error} fallbackKey="setup.password_error" /> : null}
    </form>
  );
}
