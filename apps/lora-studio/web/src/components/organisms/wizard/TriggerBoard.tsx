import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { HelpText } from "@/components/atoms/HelpText";
import { Input } from "@/components/atoms/Input";
import { ErrorState } from "@/components/molecules/ErrorState";
import { Field } from "@/components/molecules/Field";
import { PageHeader } from "@/components/templates/Page";
import { t } from "@/i18n";
import { errorCorrelationId, errorMessage } from "@/lib/error-message";
import { Link, useRouter } from "@/lib/navigation";
import { routes } from "@/lib/routes";
import { generateTriggerWord, updateWorkflow } from "@/services/workflows";

import { WizardNav } from "./WizardNav";
import type { WizardShellChildProps } from "./WizardShell";

/**
 * Dedicated trigger-word step: invent (or edit) the token after the dataset exists,
 * before Targets. Gemini uses Settings → Prompts when a custom template is set.
 */
export function TriggerBoard({ workflow, applyWorkflow, setSaveState, locked }: WizardShellChildProps) {
  const router = useRouter();

  const [triggerWord, setTriggerWord] = useState(workflow.triggerWord ?? "");
  const [generating, setGenerating] = useState(false);
  const [advancing, setAdvancing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const generateStarted = useRef(false);

  async function handleGenerate() {
    setFieldError(null);
    setError(null);
    setGenerating(true);
    setSaveState("saving");
    try {
      const result = await generateTriggerWord({
        name: workflow.name,
        type: workflow.type,
        description: workflow.description,
      });
      setTriggerWord(result.trigger_word);
      await updateWorkflow(workflow.id, { trigger_word: result.trigger_word });
      setSaveState("saved");
    } catch (cause) {
      setSaveState("error");
      setError(cause);
      setFieldError(errorMessage(cause, "start.trigger_generate_error"));
    } finally {
      setGenerating(false);
    }
  }

  // A workflow that arrives here without a trigger word gets one straight away, the way
  // Caption and Instructions run themselves — the token is invented from the name and
  // type, so there is nothing to ask first. A word already set (typed here, or on Choose
  // LoRA type) is left alone: this invents, it does not overwrite.
  useEffect(() => {
    if (locked || generateStarted.current) return;
    if (triggerWord.trim()) return;

    generateStarted.current = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void handleGenerate();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one-shot when Trigger word lands empty
  }, [locked, workflow.id]);

  async function saveTrigger() {
    const next = triggerWord.trim();
    if (!next) {
      setFieldError(t("trigger.required"));
      return false;
    }
    if (next === (workflow.triggerWord ?? "")) return true;
    setSaveState("saving");
    try {
      await updateWorkflow(workflow.id, { trigger_word: next });
      setSaveState("saved");
      return true;
    } catch (cause) {
      setSaveState("error");
      setError(cause);
      return false;
    }
  }

  async function handleNext() {
    setFieldError(null);
    setAdvancing(true);
    const ok = await saveTrigger();
    if (!ok) {
      setAdvancing(false);
      return;
    }
    try {
      applyWorkflow(await updateWorkflow(workflow.id, { current_step: "targets" }));
      router.push(routes.wizardStep(workflow.id, "targets"));
    } catch (cause) {
      setAdvancing(false);
      setSaveState("error");
      setError(cause);
    }
  }

  return (
    <>
      <PageHeader
        title={t("screen.wizard_trigger")}
        headingLevel="h2"
        actions={
          <WizardNav
            workflowId={workflow.id}
            segment="trigger"
            sourceMode={workflow.sourceMode}
            locked={locked}
          >
            <Button asChild>
              {/* Caption precedes Trigger on both source modes' rails; image review is
                  a mini-step inside Generate dataset, two rail steps back. */}
              <Link href={routes.wizardStep(workflow.id, "captions")}>{t("wizard.back")}</Link>
            </Button>
            <Button variant="primary" onClick={handleNext} disabled={advancing || generating || locked}>
              {advancing ? t("start.saving") : t("wizard.next")}
            </Button>
          </WizardNav>
        }
      />

      <div className="grid gap-4">
        {/* Full-width card like every other step; the field inside stays short, since a
            trigger word is one token (review round 8). */}
        <Card className="grid gap-3">
          <HelpText>{t("trigger.help")}</HelpText>
          <Field
            className="max-w-[calc(var(--spacing-6)*8)]"
            label={t("start.trigger_label")}
            help={t("start.trigger_help")}
            error={fieldError}
          >
            {/* Generate sits beside the input it fills, inside the field's control slot
                rather than beside the whole field — so the label still points at the
                input and an error lands under both, leaving the row aligned in every
                state (review round 10). */}
            <TriggerWordRow
              value={triggerWord}
              disabled={generating || locked}
              generating={generating}
              onChange={(next) => {
                setTriggerWord(next);
                setFieldError(null);
              }}
              onGenerate={() => void handleGenerate()}
            />
          </Field>
        </Card>

        {error ? (
          <ErrorState
            title={errorMessage(error, "start.trigger_generate_error")}
            correlationId={errorCorrelationId(error)}
          />
        ) : null}
      </div>
    </>
  );
}

/**
 * The trigger-word input with Generate beside it. Takes `Field`'s cloned wiring
 * (`id`, `aria-describedby`, `aria-invalid`) and forwards it to the input, so the
 * label and error stay attached to the control rather than to this row.
 */
function TriggerWordRow({
  id,
  "aria-describedby": describedBy,
  "aria-invalid": invalid,
  value,
  disabled,
  generating,
  onChange,
  onGenerate,
}: {
  id?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  value: string;
  disabled: boolean;
  generating: boolean;
  onChange: (value: string) => void;
  onGenerate: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input
        id={id}
        aria-describedby={describedBy}
        aria-invalid={invalid}
        className="min-w-0 flex-1 font-mono"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
      <Button type="button" variant="secondary" disabled={disabled} onClick={onGenerate}>
        {generating
          ? t("start.trigger_generating")
          : // The screen invents a word on arrival, so by the time anyone reads this
            // button there is usually one already — pressing it replaces that word
            // rather than inventing the first (review round 10).
            value.trim()
            ? t("trigger.regenerate")
            : t("start.trigger_generate")}
      </Button>
    </div>
  );
}
