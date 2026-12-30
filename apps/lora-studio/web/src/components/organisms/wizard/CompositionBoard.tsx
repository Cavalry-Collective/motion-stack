import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { SquarePlus, X } from "lucide-react";

import { Badge } from "@/components/atoms/Badge";
import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { Inset } from "@/components/atoms/Inset";
import { Select } from "@/components/atoms/Select";
import { Slider } from "@/components/atoms/Slider";
import { Textarea } from "@/components/atoms/Textarea";
import { Thumb } from "@/components/atoms/Thumb";
import { useConfirm } from "@/components/molecules/ConfirmDialog";
import { EmptyState } from "@/components/molecules/EmptyState";
import { ErrorState } from "@/components/molecules/ErrorState";
import { Field } from "@/components/molecules/Field";
import { Panel } from "@/components/molecules/Panel";
import { SectionHead } from "@/components/molecules/SectionHead";
import { SkeletonTiles } from "@/components/molecules/SkeletonGroup";
import { PageHeader } from "@/components/templates/Page";
import { SplitWithDrawer } from "@/components/templates/SplitWithDrawer";
import { t } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { errorCorrelationId, errorMessage } from "@/lib/error-message";
import { Link, useRouter } from "@/lib/navigation";
import { routes } from "@/lib/routes";
import {
  generatePlan,
  regeneratePlanSlot,
  removePlanSlot,
  resetPlanSlot,
  resetPlanTuned,
  setPlanSlotSkipped,
  tunePlanSlot,
  updatePlanComposition,
  updatePlanSlot,
  updateWorkflow,
  SLOT_ATTRIBUTE_VALUES,
} from "@/services/workflows";
import type { Plan, PlanSlot, SlotAttributeField } from "@/services/workflows";

import {
  BAND_FIELDS,
  BAND_RATIO,
  BAND_TITLE_KEY,
  FIELD_LABEL_KEY,
  captionFor,
  isComposedPlan,
  isCompositionStepParam,
  needsInstructions,
  plannedCount,
  tunedCount,
} from "./composition-model";
import type { CompositionStep } from "./composition-model";
import { PlanFigure } from "./PlanFigure";
import { PlanFormStepper, compositionSteps } from "./PlanFormStepper";
import type { PlanFormStep } from "./PlanFormStepper";
import { PlanGallery } from "./PlanGallery";
import { useUrlState } from "./use-url-state";
import { WizardNav } from "./WizardNav";
import type { WizardShellChildProps } from "./WizardShell";

/** Where a fresh plan opens: equal thirds (composition.js DEFAULT_FOCUS). */
const DEFAULT_FOCUS = 50;

/**
 * Generate dataset for a character workflow, planned by composition
 *. Three mini-steps share one
 * gallery of the planned images; only the controls above it, the card a selected tile
 * opens beside it, and the header's single primary action change:
 *
 * 1. Composition — the Focus slider; a selected tile shows its attributes.
 * 2. Instructions — the planner's text on every tile, editable on a selected one.
 * 3. Images — the Review screen, which expands and shows the renders.
 */
export function CompositionBoard({ workflow, refresh, applyWorkflow, setSaveState, locked }: WizardShellChildProps) {
  const router = useRouter();
  const { confirm } = useConfirm();
  const [plan, setPlan] = useState<Plan | null>(isComposedPlan(workflow.plan) ? workflow.plan : null);
  const [stepParam, setStepParam] = useUrlState("step");
  const [selectedId, setSelectedId] = useUrlState("slot");
  const [focus, setFocus] = useState<number>(plan?.recipe?.focus ?? DEFAULT_FOCUS);
  const [busy, setBusy] = useState<"composing" | "generating" | "expanding" | null>(null);
  const [busySlotId, setBusySlotId] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [errorFallbackKey, setErrorFallbackKey] = useState<MessageKey>("composition.load_error");
  const composeInFlight = useRef(false);
  /** Where the slider is now; the compose loop chases it. */
  const wantedFocus = useRef(focus);
  const generateInFlight = useRef(false);
  /** The plan version the instructions were last written for on entry, so a planner
   * that leaves a slot unanswered does not trigger a fresh pass on every render. */
  const autoWroteFor = useRef<string | null>(null);

  const noReferences = workflow.references.length === 0;
  const alreadyExpanded = workflow.itemSummary.total > 0;
  const step: Exclude<CompositionStep, "images"> = isCompositionStepParam(stepParam) ? stepParam : "composition";
  const anyBusy = busy !== null;
  const controlsDisabled = locked || anyBusy;
  // Expansion copied the slots onto dataset items, so the API refuses a recomposition
  // (409 PLAN_LOCKED); the controls say so by being off rather than by erroring.
  const compositionDisabled = controlsDisabled || alreadyExpanded;
  const slots = plan?.slots ?? [];
  const selected = selectedId ? (slots.find((slot) => slot.slotId === selectedId) ?? null) : null;
  const imageCount = plannedCount(slots);

  // Animated where the browser can: a tile that stays keeps its place, the ones the
  // slider adds or drops fade, so a redistribution reads as movement rather than a
  // repaint (styles/globals.css sets the timing; reduced motion zeroes it).
  const applyPlan = useCallback((next: Plan) => {
    if (typeof document.startViewTransition !== "function") {
      setPlan(next);
      return;
    }
    const transition = document.startViewTransition(() => flushSync(() => setPlan(next)));
    // The next drag step starts a new transition and skips this one, which rejects
    // `ready` with an AbortError — expected, not an error worth surfacing.
    transition.ready.catch(() => {});
  }, []);

  // Selection is in the URL, and the slot it names can be dropped by a slider move or a
  // removal — the card then goes back to the recipe rather than describing nothing.
  useEffect(() => {
    if (selectedId && plan && !plan.slots.some((slot) => slot.slotId === selectedId)) setSelectedId(null);
  }, [plan, selectedId, setSelectedId]);

  // One request in flight, always for the slider's latest position: a drag fires many
  // changes, and each round trip answers the newest rather than every step, so the
  // gallery follows the thumb and lands where it stopped.
  const compose = useCallback(
    async (nextFocus: number) => {
      wantedFocus.current = nextFocus;
      if (composeInFlight.current) return;
      composeInFlight.current = true;
      setBusy("composing");
      setError(null);
      setErrorFallbackKey(plan ? "plan.save_error" : "composition.load_error");
      setSaveState("saving");
      try {
        let sent: number;
        do {
          sent = wantedFocus.current;
          applyPlan(await updatePlanComposition(workflow.id, { focus: sent }));
        } while (wantedFocus.current !== sent);
        setSaveState("saved");
      } catch (cause) {
        setSaveState("error");
        setError(cause);
      } finally {
        setBusy(null);
        composeInFlight.current = false;
      }
    },
    [applyPlan, plan, setSaveState, workflow.id],
  );

  // A first visit has no plan to show: compose one at the default so the gallery can
  // draw. A finished step never writes, and a plan needs references to be worth having.
  useEffect(() => {
    if (plan || noReferences || locked || error) return;
    // The screen's initial fetch is a write, because the plan does not exist until it
    // is composed; the busy flag it sets is the loading state the gallery draws from.
    void compose(DEFAULT_FOCUS);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- first-visit side effect
  }, [plan, noReferences, locked]);

  const write = useCallback(
    async ({ preserveHandEdited }: { preserveHandEdited: boolean }) => {
      if (generateInFlight.current || !plan) return;
      generateInFlight.current = true;
      setBusy("generating");
      setError(null);
      setErrorFallbackKey("plan.generate_error");
      setSaveState("saving");
      try {
        applyPlan(await generatePlan(workflow.id, { preserveHandEdited }));
        // Review tiles carry the instruction text, so an expanded workflow refreshes.
        if (alreadyExpanded) await refresh();
        setSaveState("saved");
      } catch (cause) {
        setSaveState("error");
        setError(cause);
      } finally {
        setBusy(null);
        generateInFlight.current = false;
      }
    },
    [alreadyExpanded, applyPlan, plan, refresh, setSaveState, workflow.id],
  );

  // Landing on Instructions writes whatever the composition still owes, keeping hand
  // edits. Once per plan version: a planner that leaves a slot unanswered gets the
  // per-slot Reset, not an endless loop.
  useEffect(() => {
    if (step !== "instructions" || !plan || locked || anyBusy) return;
    if (!needsInstructions(plan) || autoWroteFor.current === plan.updatedAt) return;
    autoWroteFor.current = plan.updatedAt;
    void write({ preserveHandEdited: true });
  }, [step, plan, locked, anyBusy, write]);

  function handleFocus(value: number) {
    setFocus(value);
    void compose(value);
  }

  /** One slot write: the busy state sits on that tile, and the plan comes back whole. */
  async function withSlot(slotId: string, fallback: MessageKey, call: () => Promise<Plan>) {
    setBusySlotId(slotId);
    setError(null);
    setErrorFallbackKey(fallback);
    setSaveState("saving");
    try {
      applyPlan(await call());
      setSaveState("saved");
    } catch (cause) {
      setSaveState("error");
      setError(cause);
    } finally {
      setBusySlotId(null);
    }
  }

  async function handleResetAll() {
    setError(null);
    setErrorFallbackKey("plan.save_error");
    setSaveState("saving");
    setBusy("composing");
    try {
      applyPlan(await resetPlanTuned(workflow.id));
      setSaveState("saved");
    } catch (cause) {
      setSaveState("error");
      setError(cause);
    } finally {
      setBusy(null);
    }
  }

  async function handleRewriteAll() {
    if (controlsDisabled || !plan) return;
    // After expand, rewriting also rewrites the items' instructions — confirm first.
    if (alreadyExpanded && !(await confirm({ title: t("plan.regenerate_instructions_confirm") }))) return;
    autoWroteFor.current = null;
    await write({ preserveHandEdited: false });
  }

  async function handleGenerateImages() {
    if (controlsDisabled || !plan || imageCount === 0) return;
    if (
      !(await confirm({
        title: t(imageCount === 1 ? "plan.expand_confirm_one" : "plan.expand_confirm_other", { count: imageCount }),
        destructive: true,
      }))
    ) {
      return;
    }
    // Review runs the expansion itself, so this screen can hand off at once.
    setError(null);
    setErrorFallbackKey("plan.expand_error");
    setSaveState("saving");
    setBusy("expanding");
    try {
      applyWorkflow(await updateWorkflow(workflow.id, { current_step: "review" }));
      setSaveState("saved");
      router.push(routes.wizardStep(workflow.id, "review"));
    } catch (cause) {
      setSaveState("error");
      setError(cause);
      setBusy(null);
    }
  }

  const steps = compositionSteps();
  const reached = alreadyExpanded ? "images" : plan?.generatedAt ? "instructions" : step;

  function stepHref(id: PlanFormStep["id"]): string {
    return id === "images"
      ? routes.wizardStep(workflow.id, "review")
      : `${routes.wizardStep(workflow.id, "plan")}?step=${id}`;
  }

  const headerBack =
    step === "composition" ? (
      <Button asChild>
        <Link
          href={routes.wizardStep(workflow.id, "references")}
          aria-disabled={anyBusy || undefined}
          className={anyBusy ? "pointer-events-none opacity-50" : undefined}
        >
          {t("wizard.back")}
        </Link>
      </Button>
    ) : (
      <Button type="button" disabled={anyBusy} onClick={() => setStepParam("composition")}>
        {t("wizard.back")}
      </Button>
    );

  const headerPrimary = (() => {
    if (step === "composition") {
      return (
        <Button
          variant="primary"
          disabled={controlsDisabled || !plan || imageCount === 0}
          onClick={() => setStepParam("instructions")}
        >
          {t("composition.write_instructions")}
        </Button>
      );
    }
    if (alreadyExpanded) {
      return (
        <Button variant="primary" asChild>
          <Link href={routes.wizardStep(workflow.id, "review")}>{t("composition.continue_review")}</Link>
        </Button>
      );
    }
    return (
      <Button
        variant="primary"
        disabled={controlsDisabled || !plan || imageCount === 0 || needsInstructions(plan)}
        onClick={() => void handleGenerateImages()}
      >
        {busy === "expanding"
          ? t("plan.expanding")
          : t("composition.generate_images", { count: imageCount })}
      </Button>
    );
  })();

  const generating = busy === "generating";

  const drawer = selected ? (
    <SlotPanel
      slot={selected}
      step={step}
      disabled={step === "composition" ? compositionDisabled : controlsDisabled}
      busy={busySlotId === selected.slotId}
      referencePosition={selected.sourceReferencePosition}
      onClose={() => setSelectedId(null)}
      onTune={(field, value) =>
        void withSlot(selected.slotId, "plan.save_error", () =>
          tunePlanSlot(workflow.id, selected.slotId, { [field]: value }),
        )
      }
      onReset={() =>
        void withSlot(selected.slotId, "plan.save_error", () => resetPlanSlot(workflow.id, selected.slotId))
      }
      onRemove={() =>
        void withSlot(selected.slotId, "plan.save_error", () => removePlanSlot(workflow.id, selected.slotId))
      }
      onCommitInstruction={(text) =>
        void withSlot(selected.slotId, "plan.save_error", () => updatePlanSlot(workflow.id, selected.slotId, text))
      }
      onRewrite={() =>
        void withSlot(selected.slotId, "plan.slot_regenerate_error", () =>
          regeneratePlanSlot(workflow.id, selected.slotId),
        )
      }
      onSkip={(skipped) =>
        void withSlot(selected.slotId, "plan.save_error", () =>
          setPlanSlotSkipped(workflow.id, selected.slotId, skipped),
        )
      }
    />
  ) : null;

  const edited = tunedCount(slots);
  const countTrail = plan ? (
    <span className="tabular-nums">{t("composition.images_count", { count: imageCount })}</span>
  ) : null;

  // The step's controls sit on one line above the gallery, not in a card beside it: the
  // slider's whole point is watching every tile move, so the gallery keeps the full
  // width and the whole plan stays in view. The only card beside it is a selected tile's.
  const controls =
    step === "composition" ? (
      <SectionHead
        title={
          <>
            <h3 className="m-0 font-display text-300 leading-tight font-bold tracking-tight">
              {t("composition.step_composition")}
            </h3>
            <Slider
              min={0}
              max={100}
              step={1}
              value={focus}
              disabled={compositionDisabled && busy !== "composing"}
              onValueChange={handleFocus}
              aria-label={t("composition.focus_label")}
              ticks={[t("composition.focus_face"), t("composition.focus_balanced"), t("composition.focus_body")]}
              className="w-(--drawer-width) max-w-full self-center"
            />
          </>
        }
        trail={
          <>
            {countTrail}
            {edited > 0 ? (
              <>
                <span className="tabular-nums">{t("composition.tuned_count", { count: edited })}</span>
                <Button variant="link" size="sm" disabled={compositionDisabled} onClick={() => void handleResetAll()}>
                  {t("composition.reset_all")}
                </Button>
              </>
            ) : null}
          </>
        }
      />
    ) : (
      <SectionHead
        title={t("composition.step_instructions")}
        trail={
          <>
            {countTrail}
            {generating ? (
              <span role="status">{t("plan.generating")}</span>
            ) : (
              <Button size="sm" disabled={controlsDisabled || !plan} onClick={() => void handleRewriteAll()}>
                {t("composition.rewrite_all")}
              </Button>
            )}
          </>
        }
      />
    );

  return (
    <>
      <PageHeader
        title={t("screen.wizard_plan")}
        headingLevel="h2"
        actions={
          <WizardNav workflowId={workflow.id} segment="plan" sourceMode={workflow.sourceMode} locked={locked}>
            {headerBack}
            {headerPrimary}
          </WizardNav>
        }
      />

      <div className="grid gap-4" aria-busy={anyBusy || undefined}>
        {noReferences ? (
          <EmptyState
            icon={SquarePlus}
            title={t("plan.references_required_title")}
            description={t("plan.references_required")}
            action={
              <Button asChild variant="primary">
                <Link href={routes.wizardStep(workflow.id, "references")}>{t("plan.back_to_references")}</Link>
              </Button>
            }
          />
        ) : error && !anyBusy ? (
          <ErrorState
            title={errorMessage(error, errorFallbackKey)}
            correlationId={errorCorrelationId(error)}
            onRetry={() => {
              setError(null);
              if (!plan) void compose(focus);
            }}
          />
        ) : (
          <SplitWithDrawer drawer={drawer}>
            {/* On a card, like References and Review — a step's content is a raised surface
                throughout the wizard, and the stepper rides inside it as the other plan
                steps carry theirs. */}
            <Card asChild>
              <section className="grid gap-3">
                <PlanFormStepper current={step} reached={reached} steps={steps} hrefFor={stepHref} />
                {/* The step's controls on their own surface inside the card — an inset, the
                    ladder's next rung, not a nested card. */}
                <Inset>{controls}</Inset>
                {plan ? (
                  <PlanGallery
                    slots={slots}
                    selectedId={selected?.slotId ?? null}
                    onSelect={(slotId) => setSelectedId(slotId === selectedId ? null : slotId)}
                    onRemove={
                      step === "composition" && !compositionDisabled
                        ? (slotId) =>
                            void withSlot(slotId, "plan.save_error", () => removePlanSlot(workflow.id, slotId))
                        : undefined
                    }
                    disabled={locked}
                    tileState={(slot) =>
                      busySlotId === slot.slotId || (generating && slot.needsInstruction) ? { busy: true } : null
                    }
                    size={step === "composition" ? "xs" : "md"}
                    showInstructions={step === "instructions"}
                  />
                ) : (
                  <SkeletonTiles count={16} size="xs" />
                )}
              </section>
            </Card>
          </SplitWithDrawer>
        )}
      </div>
    </>
  );
}

/**
 * The card for a selected tile. On Composition it carries the attributes the band
 * varies, Reset and Remove; on Instructions the planner's text, a Reset that asks the
 * planner again, and Skip. The figure and the id are the same in both, so a tile
 * selected on one step is recognisably the same card on the next.
 */
function SlotPanel({
  slot,
  step,
  disabled,
  busy,
  referencePosition,
  onClose,
  onTune,
  onReset,
  onRemove,
  onCommitInstruction,
  onRewrite,
  onSkip,
}: {
  slot: PlanSlot;
  step: "composition" | "instructions";
  disabled: boolean;
  busy: boolean;
  referencePosition: number | null;
  onClose: () => void;
  onTune: (field: SlotAttributeField, value: string) => void;
  onReset: () => void;
  onRemove: () => void;
  onCommitInstruction: (text: string) => void;
  onRewrite: () => void;
  onSkip: (skipped: boolean) => void;
}) {
  const [draft, setDraft] = useState(slot.instruction);
  const caption = captionFor(slot);
  const band = slot.band;
  const attributes = slot.attributes;
  // The textarea follows the slot: a Reset or a rewrite replaces what is being edited.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- mirrors the slot's text
    setDraft(slot.instruction);
  }, [slot.slotId, slot.instruction]);

  if (!band || !attributes) return null;
  const locked = disabled || busy;

  return (
    <Panel
      title={slot.slotId}
      actions={
        <Button variant="ghost" size="sm" aria-label={t("composition.close_tile")} onClick={onClose}>
          <X className="size-(--icon-size-sm)" aria-hidden />
        </Button>
      }
      media={
        <Thumb ratio={BAND_RATIO[band]} tone="plain" className="mx-auto w-(--slot-min)">
          <span className="absolute h-full w-full">
            <PlanFigure band={band} attributes={attributes} label={caption} />
          </span>
        </Thumb>
      }
    >
      <p className="m-0 flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
        <span>{t(BAND_TITLE_KEY[band])}</span>
        {referencePosition ? <span>{t("composition.tile_source", { position: referencePosition })}</span> : null}
        {slot.tuned ? <Badge intent="info">{t("composition.tile_edited")}</Badge> : null}
      </p>

      {step === "composition" ? (
        <>
          {BAND_FIELDS[band].map((field) => (
            <Field key={field} label={t(FIELD_LABEL_KEY[field])}>
              <Select
                size="sm"
                value={attributes[field] ?? ""}
                disabled={locked}
                onChange={(event) => onTune(field, event.target.value)}
              >
                {field === "expression" ? (
                  <option value="" disabled>
                    {t("composition.expression_keep")}
                  </option>
                ) : null}
                {SLOT_ATTRIBUTE_VALUES[field].map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </Select>
            </Field>
          ))}
          <hr className="m-0 border-0 border-t border-border" />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex gap-2">
              <Button size="sm" onClick={onClose}>
                {t("composition.done")}
              </Button>
              {slot.tuned ? (
                <Button variant="ghost" size="sm" disabled={locked} onClick={onReset}>
                  {t("composition.reset")}
                </Button>
              ) : null}
            </span>
            <Button variant="danger" size="sm" disabled={locked} onClick={onRemove}>
              {t("composition.remove_image")}
            </Button>
          </div>
        </>
      ) : (
        <>
          <Field label={t("composition.instruction_label")}>
            <Textarea
              rows={7}
              value={draft}
              disabled={locked || slot.skipped}
              placeholder={slot.operation === "reuse" ? t("plan.slot_reuse_placeholder") : undefined}
              onChange={(event) => setDraft(event.target.value)}
              onBlur={() => {
                const text = draft.trim();
                if (text && text !== slot.instruction) onCommitInstruction(text);
              }}
            />
          </Field>
          <hr className="m-0 border-0 border-t border-border" />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex gap-2">
              <Button size="sm" onClick={onClose}>
                {t("composition.done")}
              </Button>
              {!slot.skipped ? (
                <Button variant="ghost" size="sm" disabled={locked} onClick={onRewrite}>
                  {busy ? t("plan.slot_regenerating") : t("composition.reset")}
                </Button>
              ) : null}
            </span>
            {slot.skipped ? (
              <Button size="sm" disabled={locked} onClick={() => onSkip(false)}>
                {t("composition.restore_image")}
              </Button>
            ) : (
              <Button variant="danger" size="sm" disabled={locked} onClick={() => onSkip(true)}>
                {t("composition.skip_image")}
              </Button>
            )}
          </div>
        </>
      )}
    </Panel>
  );
}
