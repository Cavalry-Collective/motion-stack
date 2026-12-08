import { useEffect, useMemo, useRef, useState } from "react";
import { SquarePlus } from "lucide-react";

import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { Chip } from "@/components/atoms/Chip";
import { Banner } from "@/components/molecules/Banner";
import { useConfirm } from "@/components/molecules/ConfirmDialog";
import {
  DataTable,
  TableBody,
  TableCell,
  TableHeaderCell,
} from "@/components/molecules/DataTable";
import { EmptyState } from "@/components/molecules/EmptyState";
import { ErrorState } from "@/components/molecules/ErrorState";
import { SectionHead } from "@/components/molecules/SectionHead";
import { ValuePillsEditor } from "@/components/molecules/ValuePillsEditor";
import { PageHeader } from "@/components/templates/Page";
import { t } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { cn } from "@/lib/cn";
import { errorCorrelationId, errorMessage } from "@/lib/error-message";
import { Link, useRouter } from "@/lib/navigation";
import { routes } from "@/lib/routes";
import { getSettings } from "@/services/settings";
import type { AxesCatalog } from "@/services/settings";
import {
  generatePlan,
  updatePlanSettings,
  regeneratePlanSlot,
  setPlanSlotSkipped,
  updatePlanSlot,
  updateWorkflow,
} from "@/services/workflows";
import type { Plan, PlanAxis } from "@/services/workflows";

import { PlanFormStepper, planFormStepIndex } from "./PlanFormStepper";
import type { PlanFormStepId } from "./PlanFormStepper";
import { PlanSlots } from "./PlanSlots";
import {
  MAX_DATASET_SIZE,
  RECOMMENDED_DATASET_SIZE,
  catalogAxesForType,
  initialAxesDraft,
  initialPlanStep,
  normalizeAxesCatalog,
  productImageCount,
  type CatalogAxis,
  type PlanStep,
} from "./plan-model";
import { useUrlState } from "./use-url-state";
import { WizardNav } from "./WizardNav";
import type { WizardShellChildProps } from "./WizardShell";

/** The `?step=` values this screen answers to — image review is its own route. */
function isFormStepParam(value: string | null): value is Exclude<PlanFormStepId, "images"> {
  return value === "select" || value === "values" || value === "instructions";
}

function axesFingerprint(axes: PlanAxis[]): string {
  return JSON.stringify(
    axes.map((axis) => ({
      name: axis.name.trim(),
      values: axis.values.map((value) => value.trim()).filter(Boolean),
    })),
  );
}

/**
 * The Instructions mini-step's regenerate action. It goes in its section heading's
 * `trail`, the slot SectionHead already offers for a section's controls (the target
 * buttons on PreviewBoard's card head are the same shape), so the button sits on the
 * title's line instead of taking a row of its own.
 */
function RegenerateButton({
  label,
  disabled,
  onClick,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <Button type="button" size="sm" disabled={disabled} onClick={onClick}>
      {label}
    </Button>
  );
}

/**
 * Generate dataset multi-step form:
 * 1. Select axes → 2. Edit values → 3. Instructions (Gemini if axes changed)
 * Header Back/Next drive the form; no in-card primary nav.
 */
export function PlanBoard({ workflow, refresh, applyWorkflow, setSaveState, locked }: WizardShellChildProps) {
  const router = useRouter();
  const { confirm } = useConfirm();
  const [plan, setPlan] = useState<Plan | null>(workflow.plan);
  const [axesCatalog, setAxesCatalog] = useState<AxesCatalog | null>(null);
  const [axesCatalogFailed, setAxesCatalogFailed] = useState(false);
  const [axesDraft, setAxesDraft] = useState<PlanAxis[]>(() =>
    initialAxesDraft(workflow.plan, workflow.type),
  );
  const [busy, setBusy] = useState<"generating" | "expanding" | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [errorFallbackKey, setErrorFallbackKey] = useState<MessageKey>("plan.generate_error");
  /** Fingerprint of axes that last produced the current plan slots. */
  const lastGeneratedAxes = useRef<string | null>(
    workflow.plan?.slots?.length && workflow.plan.axes?.length
      ? axesFingerprint(workflow.plan.axes)
      : null,
  );
  const generateInFlight = useRef(false);
  const seededFromSettings = useRef(Boolean(workflow.plan?.axes?.length));
  const [stepParam, setStepParam] = useUrlState("step");

  /**
   * `?step=` owns which mini-step is on screen — one source of truth rather than a
   * query param mirrored into component state, so the stepper's links land where they
   * say and a step survives a refresh (apps/lora-studio/web/CLAUDE.md "Shareable state lives
   * in the URL"). Where the form opens when the URL says nothing depends on the plan
   * as it was on arrival, so it is read once.
   */
  const openingStep = useRef<PlanFormStepId>(
    initialPlanStep(workflow.plan) === "review" ? "instructions" : "select",
  );
  const formStep: PlanFormStepId = isFormStepParam(stepParam) ? stepParam : openingStep.current;
  const step: PlanStep = formStep === "instructions" ? "review" : "axes";
  const axesPhase: "select" | "values" = formStep === "values" ? "values" : "select";

  // Studio Settings owns the per-type value lists; fall back to built-in until loaded.
  // The read is shared with the other screens that want Settings, so it cannot be
  // aborted on unmount — this drops the late answer instead (services/cached-resource.ts).
  useEffect(() => {
    let cancelled = false;
    getSettings()
      .then((loaded) => {
        if (cancelled) return;
        const catalog = normalizeAxesCatalog(loaded.defaults.axes_catalog);
        setAxesCatalog(catalog);
        setAxesCatalogFailed(false);
        if (!seededFromSettings.current) {
          seededFromSettings.current = true;
          setAxesDraft(initialAxesDraft(workflow.plan, workflow.type, catalog));
        }
      })
      .catch(() => {
        if (cancelled) return;
        // Built-in catalog still works if Settings is unreachable — but say so.
        setAxesCatalogFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [workflow.id, workflow.plan, workflow.type]);

  const catalog: CatalogAxis[] = useMemo(
    () => catalogAxesForType(workflow.type, axesCatalog),
    [workflow.type, axesCatalog],
  );
  const slots = plan?.slots ?? [];
  const hasPlan = slots.length > 0;
  const alreadyExpanded = workflow.itemSummary.total > 0;
  const noReferences = workflow.references.length === 0;
  const anyBusy = busy !== null;
  const controlsDisabled = locked || anyBusy;
  const [busySlotId, setBusySlotId] = useState<string | null>(null);
  const imageCount = productImageCount(axesDraft);
  const overRecommended = imageCount > RECOMMENDED_DATASET_SIZE;
  // Above RECOMMENDED_DATASET_SIZE the screen argues; above MAX_DATASET_SIZE it refuses.
  // The product grows multiplicatively, so one more value on one axis can double a
  // dataset that is already too big to be worth generating.
  const overMaximum = imageCount > MAX_DATASET_SIZE;
  // The planner drops combinations it cannot render. Both numbers are shown: the product
  // is what the axes asked for, the renderable count is what expand will actually make.
  const renderableSlots = slots.filter((slot) => !slot.skipped && !slot.needsInstruction);
  const skippedCount = slots.filter((slot) => slot.skipped).length;
  // Editing the values rebuilds the matrix, so the saved instructions describe slots that
  // no longer exist. Showing them would claim the plan covers axes it was never written
  // for — the reviewer saw S01–S60 for one set of values while editing another.
  const planIsStale = hasPlan && axesFingerprint(plan?.axes ?? []) !== axesFingerprint(axesDraft);
  const selectedNames = new Set(axesDraft.map((axis) => axis.name));

  // Furthest mini-step ever opened this session (plus plan/expand unlocks).
  // Keeps checkmarks + clicks when the user jumps back to an earlier step.
  const [maxFormStep, setMaxFormStep] = useState<PlanFormStepId>(() => {
    if (workflow.itemSummary.total > 0) return "images";
    if (workflow.plan?.slots?.length) return "instructions";
    return "select";
  });

  useEffect(() => {
    // This state records the furthest step visited in the current session.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMaxFormStep((prev) =>
      planFormStepIndex(formStep) > planFormStepIndex(prev) ? formStep : prev,
    );
  }, [formStep]);

  useEffect(() => {
    if (alreadyExpanded) {
      // A completed expansion unlocks the final form step.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setMaxFormStep("images");
      return;
    }
    if (hasPlan) {
      // A generated plan unlocks the instructions step.
      setMaxFormStep((prev) =>
        planFormStepIndex(prev) < planFormStepIndex("instructions") ? "instructions" : prev,
      );
    }
  }, [alreadyExpanded, hasPlan]);

  function setAxisEnabled(name: string, enabled: boolean) {
    if (enabled) {
      if (selectedNames.has(name)) return;
      const fromCatalog = catalog.find((axis) => axis.name === name);
      setAxesDraft((prev) => [
        ...prev,
        { name, values: fromCatalog ? [...fromCatalog.values] : [] },
      ]);
      return;
    }
    setAxesDraft((prev) => prev.filter((axis) => axis.name !== name));
  }

  function updateAxisValues(index: number, values: string[]) {
    setAxesDraft((prev) => prev.map((axis, i) => (i === index ? { ...axis, values } : axis)));
  }

  function cleanedAxes(): PlanAxis[] | null {
    const cleaned = axesDraft
      .map((axis) => ({
        name: axis.name.trim(),
        values: axis.values.map((value) => value.trim()).filter(Boolean),
      }))
      .filter((axis) => axis.name && axis.values.length > 0);
    return cleaned.length > 0 ? cleaned : null;
  }

  const formStepReached: PlanFormStepId =
    planFormStepIndex(formStep) > planFormStepIndex(maxFormStep) ? formStep : maxFormStep;

  /** Where a visited mini-step goes. Image review is its own screen; the rest are this one. */
  function formStepHref(id: PlanFormStepId): string {
    return id === "images"
      ? routes.wizardStep(workflow.id, "review")
      : `${routes.wizardStep(workflow.id, "plan")}?step=${id}`;
  }

  /** Axes to send on generate: draft first, then the saved plan (so step 3 stays usable). */
  function axesForGenerate(): PlanAxis[] | null {
    return cleanedAxes() ?? (plan?.axes?.length ? plan.axes : null);
  }

  async function handleRegenerateInstructions() {
    if (locked || busy !== null) return;
    const axes = axesForGenerate();
    if (!axes && !hasPlan) return;
    // After expand, regenerating plan also rewrites item instructions — confirm first.
    if (
      alreadyExpanded &&
      !(await confirm({ title: t("plan.regenerate_instructions_confirm") }))
    ) {
      return;
    }
    // Force a fresh Gemini pass even when axes are unchanged (overwrites hand-edits).
    lastGeneratedAxes.current = null;
    void runGenerateInstructions(axes);
  }

  async function runGenerateInstructions(axes: PlanAxis[] | null) {
    if (generateInFlight.current) return;
    generateInFlight.current = true;
    setError(null);
    setErrorFallbackKey("plan.generate_error");
    setSaveState("saving");
    setBusy("generating");
    try {
      // Persist axes when the draft has them; otherwise generate-plan reuses the saved plan.
      if (axes?.length) {
        await updatePlanSettings(workflow.id, {
          axes,
          image_count: productImageCount(axes),
        });
      }
      const generated = await generatePlan(workflow.id);
      setPlan(generated);
      setAxesDraft(generated.axes);
      lastGeneratedAxes.current = axesFingerprint(generated.axes);
      // Keep shell + Review tiles in step when items already exist (instructions synced server-side).
      if (alreadyExpanded) await refresh();
      setSaveState("saved");
    } catch (cause) {
      setSaveState("error");
      setError(cause);
    } finally {
      setBusy(null);
      generateInFlight.current = false;
    }
  }

  async function handleExpand() {
    if (!hasPlan || controlsDisabled) return;
    // Pruned slots render nothing, so confirming "expand to N images" has to count what
    // will actually be generated.
    const count = renderableSlots.length;
    // Above the recommended size the confirm stops being a formality, so it says what
    // the cost actually is. Not `destructive`: nothing is lost here, the risk is spend
    // and a weaker LoRA, and red would tell the wrong story.
    if (
      !(await confirm({
        title: t(count === 1 ? "plan.expand_confirm_one" : "plan.expand_confirm_other", { count }),
        body:
          count > RECOMMENDED_DATASET_SIZE
            ? t("plan.expand_over_recommended", { recommended: RECOMMENDED_DATASET_SIZE })
            : undefined,
        destructive: count <= RECOMMENDED_DATASET_SIZE,
      }))
    ) {
      return;
    }

    // Leave expand to Review so this screen can hand off immediately — the user
    // watches per-tile skeletons there instead of waiting on Plan for every job
    // to be queued.
    setError(null);
    setSaveState("saving");
    setBusy("expanding");
    setErrorFallbackKey("plan.expand_error");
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

  async function handleSlotSkipped(slotId: string, skipped: boolean) {
    setBusySlotId(slotId);
    setSaveState("saving");
    setError(null);
    setErrorFallbackKey("plan.save_error");
    try {
      setPlan(await setPlanSlotSkipped(workflow.id, slotId, skipped));
      setSaveState("saved");
    } catch (cause) {
      setSaveState("error");
      setError(cause);
    } finally {
      setBusySlotId(null);
    }
  }

  async function handleSlotRegenerate(slotId: string) {
    setBusySlotId(slotId);
    setSaveState("saving");
    setError(null);
    setErrorFallbackKey("plan.slot_regenerate_error");
    try {
      setPlan(await regeneratePlanSlot(workflow.id, slotId));
      setSaveState("saved");
    } catch (cause) {
      setSaveState("error");
      setError(cause);
    } finally {
      setBusySlotId(null);
    }
  }

  async function handleSlot(slotId: string, instruction: string) {
    setSaveState("saving");
    setError(null);
    setErrorFallbackKey("plan.save_error");
    try {
      const saved = await updatePlanSlot(workflow.id, slotId, instruction);
      setPlan(saved);
      setSaveState("saved");
    } catch (cause) {
      setSaveState("error");
      setError(cause);
    }
  }

  function handleHeaderBack() {
    if (anyBusy) return;
    if (formStep === "instructions") {
      setStepParam("values");
      return;
    }
    if (formStep === "values") {
      setStepParam("select");
      return;
    }
    router.push(routes.wizardStep(workflow.id, "references"));
  }

  async function handleHeaderNext() {
    if (controlsDisabled) return;

    if (formStep === "select") {
      if (axesDraft.length === 0) return;
      setError(null);
      setStepParam("values");
      return;
    }

    if (formStep === "values") {
      const cleaned = cleanedAxes();
      if (!cleaned) {
        setError(new Error(t("plan.axes_empty_error")));
        setSaveState("error");
        return;
      }
      setStepParam("instructions");
      const fingerprint = axesFingerprint(cleaned);
      if (fingerprint !== lastGeneratedAxes.current) {
        await runGenerateInstructions(cleaned);
      }
      return;
    }

    if (step === "review" && hasPlan && !alreadyExpanded) {
      await handleExpand();
    }
  }

  // Land on instructions: generate only when axes changed (or never generated).
  useEffect(() => {
    if (step !== "review" || locked || noReferences || busy || generateInFlight.current) return;
    const axes = axesForGenerate();
    if (!axes) return;
    const fingerprint = axesFingerprint(axes);
    if (fingerprint === lastGeneratedAxes.current && hasPlan) return;
    void runGenerateInstructions(axes);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- enter-instructions side effect
  }, [step]);

  const generating = busy === "generating";
  const expanding = busy === "expanding";
  const showAxesSurface = !noReferences && step === "axes";
  const showReviewSurface = !noReferences && step === "review";
  // Step 3: allow re-plan whenever we have axes or an existing plan (not only a clean draft).
  const canRegenerateInstructions =
    !locked && !generating && !expanding && (hasPlan || axesForGenerate() !== null);

  const headerBack =
    step === "axes" && axesPhase === "select" ? (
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
      <Button type="button" disabled={anyBusy} onClick={handleHeaderBack}>
        {t("wizard.back")}
      </Button>
    );

  const headerNext = (() => {
    if (step === "axes" && axesPhase === "select") {
      return (
        <Button
          variant="primary"
          disabled={controlsDisabled || axesDraft.length === 0}
          onClick={() => void handleHeaderNext()}
        >
          {t("wizard.next")}
        </Button>
      );
    }
    if (step === "axes" && axesPhase === "values") {
      return (
        <Button
          variant="primary"
          disabled={controlsDisabled || imageCount < 1 || overMaximum}
          title={overMaximum ? t("plan.over_maximum_blocked", { maximum: MAX_DATASET_SIZE }) : undefined}
          onClick={() => void handleHeaderNext()}
        >
          {t("wizard.next")}
        </Button>
      );
    }
    // Instructions: expand → image review (step 4), or jump there if already expanded.
    if (alreadyExpanded) {
      return (
        <Button variant="primary" asChild>
          <Link href={routes.wizardStep(workflow.id, "review")}>{t("wizard.next")}</Link>
        </Button>
      );
    }
    return (
      <Button
        variant="primary"
        disabled={controlsDisabled || !hasPlan || generating}
        onClick={() => void handleHeaderNext()}
      >
        {expanding ? t("plan.expanding") : t("plan.generate_and_expand")}
      </Button>
    );
  })();

  return (
    <>
      <PageHeader
        title={t("screen.wizard_plan")}
        headingLevel="h2"
        actions={
          <WizardNav
            workflowId={workflow.id}
            segment="plan"
            sourceMode={workflow.sourceMode}
            locked={locked}
          >
            {headerBack}
            {headerNext}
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
                <Link href={routes.wizardStep(workflow.id, "references")}>
                  {t("plan.back_to_references")}
                </Link>
              </Button>
            }
          />
        ) : null}

        {error && !anyBusy ? (
          <ErrorState
            title={errorMessage(error, errorFallbackKey)}
            correlationId={errorCorrelationId(error)}
            onRetry={() => {
              setError(null);
              if (step === "review") {
                const cleaned = cleanedAxes();
                if (cleaned) void runGenerateInstructions(cleaned);
              }
            }}
          />
        ) : null}

        {showAxesSurface && axesPhase === "select" ? (
          <Card className="grid gap-3">
            <PlanFormStepper
              current={formStep}
              reached={formStepReached}
              hrefFor={formStepHref}
            />
            <SectionHead title={t("plan.axes_step_select_title")} />
            <p className="m-0 text-200 text-muted-foreground">{t("plan.axes_select_body")}</p>
            {axesCatalogFailed ? (
              <Banner intent="warn">{t("plan.axes_catalog_unavailable")}</Banner>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {catalog.map((axis) => {
                const on = selectedNames.has(axis.name);
                return (
                  <Chip
                    key={axis.name}
                    disabled={controlsDisabled}
                    pressed={on}
                    className={cn("px-3", controlsDisabled && "opacity-60")}
                    onClick={() => setAxisEnabled(axis.name, !on)}
                  >
                    {axis.name}
                  </Chip>
                );
              })}
            </div>
          </Card>
        ) : null}

        {showAxesSurface && axesPhase === "values" ? (
          <Card className="grid gap-3">
            <PlanFormStepper
              current={formStep}
              reached={formStepReached}
              hrefFor={formStepHref}
            />
            <SectionHead title={t("plan.axes_step_values_title")} />
            {/* The count and the argument about it are one notice. They were a warning
                above the table and a summary below it, which put the same case twice in
                different words (vstack review comment cyhwgtn). Above the ceiling that
                message replaces the recommendation rather than stacking on it: 144 is
                over 50 and over 30, and only the ceiling is worth acting on. */}
            <Banner
              intent={overRecommended ? "warn" : "info"}
              role="status"
              aria-live="polite"
              className="grid gap-1"
            >
              <p className="m-0 font-display text-300 font-bold tabular-nums tracking-tight text-foreground">
                {t("plan.product_count", { count: imageCount })}
              </p>
              <p className="m-0 text-caption text-muted-foreground">
                {overMaximum
                  ? t("plan.over_maximum_blocked", { maximum: MAX_DATASET_SIZE })
                  : skippedCount > 0
                    ? t(
                        overRecommended
                          ? "plan.product_skipped_over_recommended"
                          : "plan.product_skipped_recommended",
                        {
                          recommended: RECOMMENDED_DATASET_SIZE,
                          skipped: skippedCount,
                          renderable: renderableSlots.length,
                        },
                      )
                    : t(
                        overRecommended
                          ? "plan.product_over_recommended"
                          : "plan.product_recommended",
                        { recommended: RECOMMENDED_DATASET_SIZE },
                      )}
              </p>
            </Banner>

            <DataTable className="min-w-(--table-min-width)">
              <thead>
                <tr>
                  <TableHeaderCell className="w-(--table-col-md)">
                    {t("plan.axis_name_label")}
                  </TableHeaderCell>
                  <TableHeaderCell>{t("plan.axis_values_label")}</TableHeaderCell>
                </tr>
              </thead>
              <TableBody>
                {axesDraft.map((axis, index) => (
                  <tr key={axis.name}>
                    <TableCell className="align-top text-200 font-medium">
                      {axis.name}
                    </TableCell>
                    <TableCell className="align-top">
                      <ValuePillsEditor
                        values={axis.values}
                        disabled={controlsDisabled}
                        label={t("plan.axis_values_label")}
                        placeholder={t("plan.axis_value_add_placeholder")}
                        removeLabel={(value) => t("plan.axis_value_remove", { value })}
                        onChange={(values) => updateAxisValues(index, values)}
                      />
                    </TableCell>
                  </tr>
                ))}
              </TableBody>
            </DataTable>
          </Card>
        ) : null}

        {showReviewSurface ? (
          <Card className="grid gap-3">
            <PlanFormStepper
              current={formStep}
              reached={formStepReached}
              hrefFor={formStepHref}
            />
            <SectionHead
              title={t("plan.card_title")}
              trail={
                <RegenerateButton
                  label={generating ? t("plan.generating") : t("plan.regenerate_instructions")}
                  disabled={!canRegenerateInstructions}
                  onClick={() => void handleRegenerateInstructions()}
                />
              }
            />

            {planIsStale && !generating ? (
              <Banner intent="warn" className="grid gap-1">
                <p className="m-0 text-200 font-medium text-foreground">{t("plan.stale_title")}</p>
                <p className="m-0 text-caption text-muted-foreground">{t("plan.stale_body")}</p>
              </Banner>
            ) : null}

            {hasPlan || generating ? (
              <PlanSlots
                key={generating ? "loading" : planIsStale ? "stale" : plan?.updatedAt}
                slots={
                  hasPlan && !planIsStale
                    ? slots
                    : placeholderSlotsFromAxes(cleanedAxes() ?? axesDraft)
                }
                references={workflow.references}
                disabled={controlsDisabled}
                loading={generating}
                onCommit={(slotId, instruction) => void handleSlot(slotId, instruction)}
                onSetSkipped={(slotId, skipped) => void handleSlotSkipped(slotId, skipped)}
                onRegenerate={(slotId) => void handleSlotRegenerate(slotId)}
                busySlotId={busySlotId}
              />
            ) : null}
          </Card>
        ) : null}
      </div>
    </>
  );
}

function placeholderSlotsFromAxes(axes: PlanAxis[]) {
  if (axes.length === 0) {
    return Array.from({ length: 4 }, (_, index) => ({
      slotId: `S${String(index + 1).padStart(2, "0")}`,
      label: "…",
      instruction: "",
      handEdited: false,
      skipped: false,
      skipReason: null,
      needsInstruction: false,
      skipOverride: null,
      operation: "edit" as const,
      sourceReferenceId: null,
      sourceReferencePosition: null,
      changes: [],
      band: null,
      attributes: null,
      defaults: null,
      tuned: false,
    }));
  }
  // Lightweight cross-product labels for skeleton rows only
  let combos: string[][] = [[]];
  for (const axis of axes) {
    const values = axis.values.filter((value) => value.trim());
    if (values.length === 0) continue;
    combos = combos.flatMap((combo) => values.map((value) => [...combo, value]));
  }
  if (combos.length === 0 || (combos.length === 1 && combos[0].length === 0)) {
    return Array.from({ length: 4 }, (_, index) => ({
      slotId: `S${String(index + 1).padStart(2, "0")}`,
      label: "…",
      instruction: "",
      handEdited: false,
      skipped: false,
      skipReason: null,
      needsInstruction: false,
      skipOverride: null,
      operation: "edit" as const,
      sourceReferenceId: null,
      sourceReferencePosition: null,
      changes: [],
      band: null,
      attributes: null,
      defaults: null,
      tuned: false,
    }));
  }
  return combos.map((combo, index) => ({
    slotId: `S${String(index + 1).padStart(2, "0")}`,
    label: combo.join(" · "),
    instruction: "",
    handEdited: false,
    skipped: false,
    skipReason: null,
    needsInstruction: false,
    skipOverride: null,
    operation: "edit" as const,
    sourceReferenceId: null,
    sourceReferencePosition: null,
    changes: [],
    band: null,
    attributes: null,
    defaults: null,
    tuned: false,
  }));
}
