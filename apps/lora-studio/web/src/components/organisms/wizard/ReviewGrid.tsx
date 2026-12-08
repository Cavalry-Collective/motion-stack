import { useEffect, useRef, useState } from "react";

import { ChevronDown, Download, SquarePlus } from "lucide-react";

import { Badge } from "@/components/atoms/Badge";
import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { useConfirm } from "@/components/molecules/ConfirmDialog";
import { EmptyState } from "@/components/molecules/EmptyState";
import { ErrorState } from "@/components/molecules/ErrorState";
import { MenuItem, MenuPop } from "@/components/molecules/MenuPop";
import { SectionHead } from "@/components/molecules/SectionHead";
import { SkeletonTiles } from "@/components/molecules/SkeletonGroup";
import { Tile, TileGrid, tileTone } from "@/components/molecules/Tile";
import { PageHeader } from "@/components/templates/Page";
import { SplitWithDrawer } from "@/components/templates/SplitWithDrawer";
import { t } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { errorCorrelationId, errorMessage } from "@/lib/error-message";
import { Link, useRouter } from "@/lib/navigation";
import { routes } from "@/lib/routes";
import { ApiError } from "@/services/api-error";
import { expandWorkflow, regenerateItem } from "@/services/dataset";
import type { DatasetItem } from "@/services/dataset";
import { updateWorkflow } from "@/services/workflows";
import type { PlanSlot } from "@/services/workflows";

import { BAND_RATIO, BAND_TITLE_KEY, captionFor, groupSlotsByBand, isComposedPlan } from "./composition-model";
import { countItems } from "./dataset-model";
import { coverageLabelForItem, coverageLabelsBySlotId } from "./plan-model";
import { PlanFigure } from "./PlanFigure";
import { PlanFormStepper, compositionSteps } from "./PlanFormStepper";
import type { PlanFormStepId } from "./PlanFormStepper";
import { ReviewItemDrawer } from "./ReviewItemDrawer";
import { useDatasetItems } from "./use-dataset-items";
import { useUrlState } from "./use-url-state";
import { WizardNav } from "./WizardNav";
import type { WizardShellChildProps } from "./WizardShell";

/**
 * Step 4 of Generate dataset: image tiles while jobs run, regenerate failed, then
 * Next advances to Caption. Captions no longer live here.
 */
export function ReviewGrid({ workflow, applyWorkflow, setSaveState, locked }: WizardShellChildProps) {
  const router = useRouter();
  const { confirm } = useConfirm();
  const [selectedId, setSelectedId] = useUrlState("item");
  const [advancing, setAdvancing] = useState(false);
  const [expanding, setExpanding] = useState(false);
  const [regenerating, setRegenerating] = useState<"failed" | "all" | null>(null);
  const [refineInstructions, setRefineInstructions] = useState<Record<string, string>>({});
  const [refinedFromVersionIds, setRefinedFromVersionIds] = useState<Record<string, string | null>>({});
  const [error, setError] = useState<unknown>(null);
  const [errorFallbackKey, setErrorFallbackKey] = useState<MessageKey>("review.load_error");
  const expandStarted = useRef(false);

  const planSlots = workflow.plan?.slots ?? [];
  // A composed plan (specs/009-plan-composition) keeps its three bands here, so the
  // tiles sit where the operator left them on Composition and Instructions.
  const composed = isComposedPlan(workflow.plan);
  const instructionBySlotId = new Map(
    planSlots.map((slot) => [slot.slotId, slot.instruction] as const),
  );
  // Rebuild axis:value labels from the plan so tiles/drawer never show bare values
  // like "standing" when stored item labels are still from an older expand.
  const coverageBySlotId = composed
    ? new Map(planSlots.map((slot) => [slot.slotId, captionFor(slot)] as const))
    : coverageLabelsBySlotId(workflow.plan?.axes ?? []);

  const { status, items, error: loadError, isStale, reload } = useDatasetItems(workflow.id, {
    pollWhile: expanding,
  });

  function beginExpand() {
    setExpanding(true);
    setError(null);
    setErrorFallbackKey("plan.expand_error");
    setSaveState("saving");

    void expandWorkflow(workflow.id)
      .then(() => {
        setSaveState("saved");
        reload();
      })
      .catch((cause: unknown) => {
        if (cause instanceof ApiError && cause.code === "ALREADY_EXPANDED") {
          setSaveState("saved");
          reload();
          return;
        }
        setSaveState("error");
        setError(cause);
      })
      .finally(() => {
        setExpanding(false);
      });
  }

  useEffect(() => {
    if (locked || expandStarted.current) return;
    if (status !== "ready" || isStale) return;
    if (items.length > 0) return;
    if (planSlots.length === 0) return;

    expandStarted.current = true;
    // Entering an empty review with a plan intentionally starts the external job.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    beginExpand();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one-shot when Review lands empty with a plan
  }, [locked, status, isStale, items.length, planSlots.length, workflow.id]);

  const counts = countItems(items);

  const selected = items.find((item) => item.id === selectedId) ?? null;
  const showSlotSkeletons =
    expanding ||
    (status === "ready" && items.length === 0 && planSlots.length > 0 && !error && !locked);
  // Both are "tiles are still coming" — the chrome (stepper, card, title) is already
  // known and renders now; only the tile area itself is a placeholder
  // (apps/lora-studio/web/CLAUDE.md "skeleton only what is genuinely still due").
  const showTileSkeleton = status === "loading" || showSlotSkeletons;

  async function handleRegenerate(scope: "failed" | "all") {
    if (regenerating || locked) return;
    const targets =
    scope === "failed"
      ? items.filter((item) => item.status === "failed" && Boolean(item.instruction?.trim()))
      : items.filter(
          (item) =>
            item.status !== "generating" &&
            item.status !== "pending" &&
            Boolean(item.instruction?.trim() || (item.slotId && instructionBySlotId.get(item.slotId)?.trim())),
        );
    if (targets.length === 0) return;
    if (
      scope === "all" &&
      !(await confirm({ title: t("review.regenerate_all_confirm", { count: targets.length }) }))
    ) {
      return;
    }

    setRegenerating(scope);
    setSaveState("saving");
    setError(null);
    setErrorFallbackKey("review.regenerate_error");
    try {
      // Prefer the plan slot text (source of truth after re-planning) over a stale item copy.
      const results = await Promise.allSettled(
        targets.map((item) => {
          const fromPlan =
            item.slotId != null ? instructionBySlotId.get(item.slotId) : undefined;
          const instruction = fromPlan?.trim() || item.instruction || undefined;
          return regenerateItem(item.id, instruction ? { instruction } : undefined);
        }),
      );
      const firstFailure = results.find((result) => result.status === "rejected");
      if (firstFailure && firstFailure.status === "rejected") {
        setSaveState("error");
        setError(firstFailure.reason);
      } else {
        setSaveState("saved");
      }
    } finally {
      setRegenerating(null);
      reload();
    }
  }

  async function handleNext() {
    setAdvancing(true);
    setSaveState("saving");
    try {
      applyWorkflow(await updateWorkflow(workflow.id, { current_step: "captions" }));
      router.push(routes.wizardStep(workflow.id, "captions"));
    } catch {
      setAdvancing(false);
      setSaveState("error");
    }
  }

  const jobsInFlight = counts.generating > 0 || expanding;

  const stepper = (
    <PlanFormStepper
      current="images"
      reached="images"
      steps={composed ? compositionSteps() : undefined}
      // Earlier generate steps live on /plan; the param says which one to open.
      hrefFor={(step: PlanFormStepId) =>
        step === "images" ? null : `${routes.wizardStep(workflow.id, "plan")}?step=${step}`
      }
    />
  );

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
            <Button asChild>
              <Link href={routes.wizardStep(workflow.id, "plan")}>{t("wizard.back")}</Link>
            </Button>
            <Button
              variant="primary"
              onClick={handleNext}
              disabled={advancing || counts.generating > 0 || items.length === 0}
            >
              {t("wizard.next")}
            </Button>
          </WizardNav>
        }
      />

      {/* Off the card only for the states that bring their own full-bleed surface —
          a load error, an expand error, or the never-planned-yet empty state. Anything
          headed for a tile grid (loading or the confirmed-empty pending state) keeps
          the same card/stepper/title chrome the moment it lands, below. */}
      {items.length > 0 || showTileSkeleton ? null : <div className="mb-4">{stepper}</div>}

      {showTileSkeleton ? (
        <Card asChild>
          <section className="grid gap-3">
            {stepper}
            <SectionHead title={t("review.card_title")} />
            {status === "loading" ? (
              // Generic skeleton only — the items fetch hasn't resolved yet, so nothing
              // is known to actually be generating. PendingSlotGrid ("Generating"
              // badges) is for the confirmed-empty case, once status is "ready".
              <SkeletonTiles count={planSlots.length > 0 ? planSlots.length : 8} />
            ) : (
              <PendingSlotGrid slots={planSlots} composed={composed} />
            )}
          </section>
        </Card>
      ) : status === "error" ? (
        <ErrorState
          title={errorMessage(loadError, "review.load_error")}
          correlationId={errorCorrelationId(loadError)}
          onRetry={reload}
        />
      ) : error && items.length === 0 ? (
        <ErrorState
          title={errorMessage(error, errorFallbackKey)}
          correlationId={errorCorrelationId(error)}
          onRetry={() => {
            expandStarted.current = true;
            beginExpand();
          }}
        />
      ) : items.length === 0 ? (
        <EmptyState
          icon={SquarePlus}
          title={t("review.empty_title")}
          description={t("review.empty_body")}
          action={
            <Button asChild variant="primary">
              <Link href={routes.wizardStep(workflow.id, "plan")}>{t("review.empty_action")}</Link>
            </Button>
          }
        />
      ) : (
        <SplitWithDrawer
          drawer={
            selected ? (
              <ReviewItemDrawer
                // Keyed on the item alone: every poll changes `updatedAt`, and remounting
                // on that threw away the instruction the user was still waiting on. The
                // image refreshes without a remount — its URL carries the version.
                key={selected.id}
                item={selected}
                coverageLabel={coverageLabelForItem(selected, coverageBySlotId)}
                instruction={refineInstructions[selected.id] ?? ""}
                onInstructionChange={(value) =>
                  setRefineInstructions((current) => ({ ...current, [selected.id]: value }))
                }
                refinedFromVersionId={refinedFromVersionIds[selected.id] ?? null}
                onRefineStarted={(versionId) =>
                  setRefinedFromVersionIds((current) => ({ ...current, [selected.id]: versionId }))
                }
                onClose={() => setSelectedId(null)}
                onChanged={reload}
              />
            ) : null
          }
        >
          <div className="grid gap-4">
            {/* On a card, like References and Generate dataset — a step's content area
                is a raised surface throughout the wizard (review round 8). */}
            <Card asChild>
              <section className="grid gap-3">
                {/* Inside the card, where the plan steps carry theirs (review round 9). */}
                {stepper}
                <SectionHead
                  // Titled like the plan steps it follows — this is mini-step 4. The
                  // done/generating/failed tally lived here until the tiles below made
                  // it a second telling of the same thing (review round 6).
                  title={t("review.card_title")}
                  trail={
                    items.length > 0 && !jobsInFlight ? (
                      <RegenerateSplitButton
                        failedCount={counts.failed}
                        totalReady={
                          items.filter(
                            (item) =>
                              item.status !== "generating" &&
                              item.status !== "pending" &&
                              Boolean(
                                item.instruction?.trim() ||
                                  (item.slotId && instructionBySlotId.get(item.slotId)?.trim()),
                              ),
                          ).length
                        }
                        regenerating={regenerating}
                        disabled={locked || regenerating !== null}
                        onRegenerateFailed={() => void handleRegenerate("failed")}
                        onRegenerateAll={() => void handleRegenerate("all")}
                      />
                    ) : null
                  }
                />

                {composed ? (
                  <BandedTiles
                    slots={planSlots}
                    items={items}
                    selectedId={selectedId}
                    coverageBySlotId={coverageBySlotId}
                    onSelect={setSelectedId}
                  />
                ) : (
                  <TileGrid>
                    {items.map((item, index) => (
                      <ReviewTile
                        key={item.id}
                        item={item}
                        index={index}
                        coverageLabel={coverageLabelForItem(item, coverageBySlotId)}
                        selected={item.id === selectedId}
                        onSelect={() => setSelectedId(item.id)}
                      />
                    ))}
                  </TileGrid>
                )}
              </section>
            </Card>

            {error ? (
              <ErrorState
                title={errorMessage(error, errorFallbackKey)}
                correlationId={errorCorrelationId(error)}
              />
            ) : null}
          </div>
        </SplitWithDrawer>
      )}
    </>
  );
}

/**
 * Split control: primary action regenerates failed (or all if none failed), chevron
 * opens failed vs all.
 */
function RegenerateSplitButton({
  failedCount,
  totalReady,
  regenerating,
  disabled,
  onRegenerateFailed,
  onRegenerateAll,
}: {
  failedCount: number;
  totalReady: number;
  regenerating: "failed" | "all" | null;
  disabled: boolean;
  onRegenerateFailed: () => void;
  onRegenerateAll: () => void;
}) {
  const primaryIsFailed = failedCount > 0;
  const primaryLabel =
    regenerating === "failed"
      ? t("review.regenerating_failed")
      : regenerating === "all"
        ? t("review.regenerating_all")
        : primaryIsFailed
          ? t("review.regenerate_failed", { count: failedCount })
          : t("review.regenerate_all", { count: totalReady });

  return (
    <span className="inline-flex items-stretch">
      {/* Default size, matching the plan screen's Regenerate instructions — the two
          sit at the same level of the same flow (review round 6). */}
      <Button
        className="rounded-r-none"
        disabled={disabled || totalReady === 0 || (primaryIsFailed && failedCount === 0)}
        onClick={primaryIsFailed ? onRegenerateFailed : onRegenerateAll}
      >
        {primaryLabel}
      </Button>
      <MenuPop
        align="end"
        trigger={
          <Button
            disabled={disabled || totalReady === 0}
            aria-label={t("review.regenerate_menu")}
            className="rounded-l-none border-l-0 px-1"
          >
            <ChevronDown className="size-(--icon-size-sm)" aria-hidden />
          </Button>
        }
      >
        <MenuItem disabled={failedCount === 0 || regenerating !== null} onSelect={onRegenerateFailed}>
          {t("review.regenerate_failed", { count: failedCount })}
        </MenuItem>
        <MenuItem disabled={totalReady === 0 || regenerating !== null} onSelect={onRegenerateAll}>
          {t("review.regenerate_all", { count: totalReady })}
        </MenuItem>
      </MenuPop>
    </span>
  );
}

function ReviewTile({
  item,
  index,
  coverageLabel,
  selected,
  onSelect,
}: {
  item: DatasetItem;
  index: number;
  coverageLabel: string | null;
  selected: boolean;
  onSelect: () => void;
}) {
  const label =
    coverageLabel ||
    item.label ||
    item.slotId ||
    t("captions.image_position", { position: index + 1 });
  const waiting = item.status === "generating" || item.status === "pending";
  // A tile that already has a render is being refined, not generated — the blurred
  // image under the sweep is the previous version, so the word has to match it.
  const imageUrl = item.thumbnailUrl ?? item.url;

  return (
    <Tile
      // The grid favours the small derivative for a fast load; the drawer (opened by
      // onSelect below) still shows the full-resolution `item.url` (ReviewItemDrawer.tsx).
      imageUrl={imageUrl}
      imageAlt={label}
      placeholder={String(index + 1).padStart(2, "0")}
      tone={tileTone(index)}
      fit="contain"
      busy={waiting}
      statusOverlay={
        waiting ? (
          <span className="font-medium">
            {imageUrl ? t("review.status_refining") : t("review.status_generating")}
          </span>
        ) : null
      }
      selected={selected}
      onSelect={onSelect}
      selectLabel={t("review.open_item", { label })}
      overlay={
        item.url ? (
          <a
            href={item.url}
            download
            aria-label={t("review.download_image", { label })}
            className="grid size-8 place-items-center rounded-full bg-surface/90 text-foreground opacity-0 shadow-sm transition-opacity group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            <Download size={16} aria-hidden />
          </a>
        ) : null
      }
      meta={
        item.status === "failed" && !item.url ? (
          // A failed regenerate keeps the item's prior successful version and url
          // (dataset-items.repo.js `update` COALESCEs current_version_id) — only a
          // failure with nothing to show is actually "Failed".
          <Badge intent="bad">{t("review.status_failed")}</Badge>
        ) : (
          <span className="block min-w-0 truncate">{label}</span>
        )
      }
    />
  );
}

/**
 * The rendered tiles under their plan bands, in plan order — the gallery the operator
 * composed, with images in place of figures. An item whose slot the plan no longer
 * lists trails at the end, unbanded, rather than disappearing.
 */
function BandedTiles({
  slots,
  items,
  selectedId,
  coverageBySlotId,
  onSelect,
}: {
  slots: PlanSlot[];
  items: DatasetItem[];
  selectedId: string | null;
  coverageBySlotId: Map<string, string>;
  onSelect: (id: string) => void;
}) {
  const bySlotId = new Map(items.map((item) => [item.slotId, item] as const));
  const placed = new Set<string>();
  const tile = (item: DatasetItem) => (
    <ReviewTile
      key={item.id}
      item={item}
      index={items.indexOf(item)}
      coverageLabel={coverageLabelForItem(item, coverageBySlotId)}
      selected={item.id === selectedId}
      onSelect={() => onSelect(item.id)}
    />
  );
  const bands = groupSlotsByBand(slots)
    .map((group) => ({
      band: group.band,
      items: group.slots.flatMap((slot) => {
        const item = bySlotId.get(slot.slotId);
        if (!item) return [];
        placed.add(item.id);
        return [item];
      }),
    }))
    .filter((group) => group.items.length > 0);
  const unbanded = items.filter((item) => !placed.has(item.id));

  return (
    <div className="grid gap-4">
      {bands.map((group) => (
        <section key={group.band} aria-label={t(BAND_TITLE_KEY[group.band])} className="grid gap-2">
          <SectionHead
            title={
              <h4 className="m-0 font-mono text-caption font-medium tracking-caps text-muted-foreground uppercase">
                {t(BAND_TITLE_KEY[group.band])}
              </h4>
            }
            trail={<span className="tabular-nums">{group.items.length}</span>}
          />
          <TileGrid>{group.items.map(tile)}</TileGrid>
        </section>
      ))}
      {unbanded.length > 0 ? <TileGrid>{unbanded.map(tile)}</TileGrid> : null}
    </div>
  );
}

/**
 * One indeterminate tile per planned slot while expand creates real dataset rows. A
 * composed slot keeps its figure under the sweep, so the wall the operator composed
 * is the wall that fills in.
 */
function PendingSlotGrid({ slots, composed }: { slots: PlanSlot[]; composed: boolean }) {
  return (
    <TileGrid>
      <span className="sr-only" role="status">
        {t("review.expanding_status")}
      </span>
      {slots.map((slot, index) => {
        const label = composed ? captionFor(slot) : slot.label || slot.slotId;
        return (
          <Tile
            key={slot.slotId}
            imageAlt={label}
            placeholder={String(index + 1).padStart(2, "0")}
            tone={composed ? "plain" : tileTone(index)}
            ratio={composed && slot.band ? BAND_RATIO[slot.band] : undefined}
            artwork={
              composed && slot.band && slot.attributes ? (
                <PlanFigure band={slot.band} attributes={slot.attributes} label={label} />
              ) : null
            }
            busy
            statusOverlay={<span className="font-medium">{t("review.status_generating")}</span>}
          />
        );
      })}
    </TileGrid>
  );
}
