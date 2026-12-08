import { useRef, useState } from "react";
import type { FormEvent } from "react";

import { Button } from "@/components/atoms/Button";
import { Input } from "@/components/atoms/Input";
import { Field } from "@/components/molecules/Field";
import { t } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { ApiError, NETWORK_ERROR_CODE, REQUEST_TIMEOUT_CODE } from "@/services/api-error";
import { signIn } from "@/services/auth";

export type PasswordOutcome = Awaited<ReturnType<typeof signIn>>;

/**
 * The password step (design/login.html). The backend answers with what comes next — the
 * app for a trusted device, otherwise the code or enrolment — and `SignInFlow` moves on.
 * `notice` carries a message from a later step that sent the user back here.
 */
export function LoginForm({
  onAccepted,
  notice,
}: {
  onAccepted: (outcome: PasswordOutcome) => void;
  notice?: MessageKey | null;
}) {
  const [password, setPassword] = useState("");
  const [errorKey, setErrorKey] = useState<MessageKey | null>(notice ?? null);
  const [correlationId, setCorrelationId] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    // Nothing to send: say so here rather than letting the server's validation error
    // read as "something went wrong".
    if (password === "") {
      setErrorKey("login.password_required");
      setCorrelationId(null);
      passwordRef.current?.focus();
      return;
    }
    setPending(true);
    setErrorKey(null);
    setCorrelationId(null);

    try {
      onAccepted(await signIn(password));
    } catch (cause) {
      setPending(false);
      if (cause instanceof ApiError && cause.status === 401) {
        setErrorKey("login.invalid_password");
      } else if (cause instanceof ApiError && cause.code === NETWORK_ERROR_CODE) {
        setErrorKey("error.offline");
      } else if (cause instanceof ApiError && cause.code === REQUEST_TIMEOUT_CODE) {
        setErrorKey("login.timeout");
      } else {
        setErrorKey("error.unexpected");
        setCorrelationId(cause instanceof ApiError ? cause.correlationId : null);
      }
      // Back in the field with the last attempt selected, so typing starts the retry.
      passwordRef.current?.focus();
      passwordRef.current?.select();
    }
  }

  return (
    // Shares its transition name with the "Password accepted" row, so the form folds into it.
    <form className="grid gap-3 [view-transition-name:auth-password]" onSubmit={handleSubmit} noValidate>
      <Field
        label={t("login.password_label")}
        error={
          errorKey ? (
            <>
              {t(errorKey)}
              {correlationId ? (
                <span className="mt-1 block font-mono">{t("error.reference", { id: correlationId })}</span>
              ) : null}
            </>
          ) : null
        }
      >
        <Input
          ref={passwordRef}
          type="password"
          autoComplete="current-password"
          // The sole control on a dedicated sign-in screen, so focus is already
          // where a keyboard user is headed.
          // eslint-disable-next-line jsx-a11y/no-autofocus
          autoFocus
          invalid={errorKey !== null}
          value={password}
          onChange={(event) => {
            setPassword(event.target.value);
            // The message described the last attempt; typing starts a new one.
            setErrorKey(null);
            setCorrelationId(null);
          }}
        />
      </Field>

      <Button type="submit" variant="primary" block busy={pending}>
        {pending ? t("login.submitting") : t("login.submit")}
      </Button>
    </form>
  );
}
