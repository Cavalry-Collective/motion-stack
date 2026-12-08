import { useState } from "react";
import type { Ref } from "react";

import { Input } from "@/components/atoms/Input";
import { Field } from "@/components/molecules/Field";
import { t } from "@/i18n";
import { MIN_PASSWORD_LENGTH, newPasswordErrors } from "@/lib/password-rules";

/**
 * A new password and its confirmation, used by Settings → Access and first-time setup.
 * Each field's error waits until that field has been left with something in it, or
 * until the form was submitted (apps/lora-studio/web/CLAUDE.md "Forms"): tabbing through an
 * empty field is not an attempt, so the first letter typed later is not an error.
 * Renders two fields with no wrapper, so the caller's grid places them.
 */
export function NewPasswordFields({
  next,
  confirm,
  onNextChange,
  onConfirmChange,
  nextLabel,
  confirmLabel = t("settings.confirm_password_label"),
  submitted,
  nextRef,
  confirmRef,
}: {
  next: string;
  confirm: string;
  onNextChange: (value: string) => void;
  onConfirmChange: (value: string) => void;
  nextLabel: string;
  confirmLabel?: string;
  /** Shows every error, as a submit press does. */
  submitted: boolean;
  nextRef?: Ref<HTMLInputElement>;
  confirmRef?: Ref<HTMLInputElement>;
}) {
  const [nextLeft, setNextLeft] = useState(false);
  const [confirmLeft, setConfirmLeft] = useState(false);
  const errors = newPasswordErrors(next, confirm);
  const nextError =
    submitted && errors.next === "required"
      ? t("settings.new_password_required")
      : (nextLeft || submitted) && errors.next === "too-short"
        ? t("settings.password_too_short", { min: MIN_PASSWORD_LENGTH })
        : undefined;
  const confirmError =
    submitted && errors.confirm === "required"
      ? t("settings.confirm_password_required")
      : (confirmLeft || submitted) && errors.confirm === "mismatch"
        ? t("settings.password_mismatch")
        : undefined;

  return (
    <>
      <Field label={nextLabel} error={nextError}>
        <Input
          ref={nextRef}
          type="password"
          autoComplete="new-password"
          invalid={nextError !== undefined}
          value={next}
          onChange={(event) => onNextChange(event.target.value)}
          onBlur={() => {
            if (next !== "") setNextLeft(true);
          }}
        />
      </Field>
      <Field label={confirmLabel} error={confirmError}>
        <Input
          ref={confirmRef}
          type="password"
          autoComplete="new-password"
          invalid={confirmError !== undefined}
          value={confirm}
          onChange={(event) => onConfirmChange(event.target.value)}
          onBlur={() => {
            if (confirm !== "") setConfirmLeft(true);
          }}
        />
      </Field>
    </>
  );
}
