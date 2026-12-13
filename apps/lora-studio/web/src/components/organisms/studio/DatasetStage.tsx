import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ImagePlus } from "lucide-react";

import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { Inset } from "@/components/atoms/Inset";
import { useConfirm } from "@/components/molecules/ConfirmDialog";
import { Disclosure } from "@/components/molecules/Disclosure";
import { EmptyState } from "@/components/molecules/EmptyState";
import { MenuItem } from "@/components/molecules/MenuPop";
import { SegmentedControl } from "@/components/molecules/SegmentedControl";
import { ActionError } from "@/components/molecules/ActionError";
import { Banner } from "@/components/molecules/Banner";
import { ErrorState } from "@/components/molecules/ErrorState";
import { SkeletonTiles } from "@/components/molecules/SkeletonGroup";
import { SplitButton } from "@/components/molecules/SplitButton";
import type { SplitButtonHandle } from "@/components/molecules/SplitButton";
import { PageHeader } from "@/components/templates/Page";
import { SplitWithDrawer } from "@/components/templates/SplitWithDrawer";
import { t, tCount } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { cn } from "@/lib/cn";
import { errorCorrelationId, errorMessage } from "@/lib/error-message";
import { Link, useRouter } from "@/lib/navigation";
import { routes } from "@/lib/routes";
import { useStaleHeld } from "@/lib/stale-hold";
import { runViewTransition } from "@/lib/view-transition";
import { DESKTOP_QUERY, useMediaQuery } from "@/lib/use-media-query";
import { workflowTypeLabel } from "@/lib/workflow-labels";
import { ApiError } from "@/services/api-error";
import { deleteItem, expandWorkflow, regenerateItem, runCaptions, updateItem } from "@/services/dataset";
import { terminateJob } from "@/services/jobs";
import { getSettings } from "@/services/settings";
import type { AxesCatalog } from "@/services/settings";
import {
  DATASET_SIZES,
  generatePlan,
  regeneratePlanSlot,
  removePlanSlot,
  setPlanSlotSkipped,
  updatePlanSettings,
  updatePlannerPrompt,
  updatePlanSlot,
  updateWorkflow,
} from "@/services/workflows";
import type { DatasetSize, Plan, PlanAxis, UpdateWorkflowInput, Workflow, WorkflowDetail } from "@/services/workflows";
import { useJobsInFlight } from "@/store/jobs";

import { isComposedPlan, needsInstructions, plannedCount } from "../wizard/composition-model";
import { countItems, hasCaption, runningCaptionJob } from "../wizard/dataset-model";
import {
  MAX_DATASET_SIZE,
  catalogAxesForType,
  estimateJobMinutes,
  initialAxesDraft,
  normalizeAxesCatalog,
  productImageCount,
} from "../wizard/plan-model";
import { useConnections } from "@/lib/use-connections";
import { useNow } from "@/lib/use-now";
import { useDatasetItems } from "../wizard/use-dataset-items";
import { useUrlState } from "../wizard/use-url-state";
import type { SaveState } from "../wizard/WizardShell";
import { CLOTHING_LABEL_KEY, ClothingChoice } from "./ClothingChoice";
import { CompositionPhase } from "./CompositionPhase";
import { ConnectAction } from "./ConnectAction";
import { DatasetGallery } from "./DatasetGallery";
import {
  MIN_TRAINING_IMAGES,
  bandProgress,
  focusLabelKey,
  galleryEntries,
  generationProgress,
  generationRampUp,
  addsReferencePhoto,
  imagesToGenerate,
  runningBatch,
  instructionFor,
  isWaiting,
  plannedFromAxes,
  resolvePhase,
  reviewBlocker,
  runningGeneration,
} from "./dataset-stage-model";
import type { GalleryEntry } from "./dataset-stage-model";
import { GenerationPhase } from "./GenerationPhase";
import { ImageDrawer } from "./ImageDrawer";
import { drawerImage, tileImage, travelImage } from "./image-travel";
import { InstructionsPhase } from "./InstructionsPhase";
import { StageMainAction } from "./StageMainAction";
import { PlannerAdvanced } from "./PlannerAdvanced";
import { ReviewPhase } from "./ReviewPhase";
import { derivePhase } from "./stage-model";
import type { DatasetPhase } from "./stage-model";
import { useComposition } from "./use-composition";
import { WriteGuidanceDialog } from "./WriteGuidanceDialog";

const SIZE_LABEL_KEY: Record<DatasetSize, MessageKey> = {
  low: "composition.size_low",
  standard: "composition.size_standard",
  max: "composition.size_max",
};

/** Where a fresh character plan opens: equal thirds (composition.js DEFAULT_FOCUS). */
const DEFAULT_FOCUS = 50;
/** How often the "waiting for a GPU" time ticks between polls. */
const RAMP_UP_CLOCK_MS = 1000;
/** What the screen shows before a plan exists. The backend picks the size a new plan starts at. */
const DEFAULT_SIZE: DatasetSize = "standard";

/** A plan composed before the size choice carries none; its slot count says which it was. */
function sizeOfPlan(plan: Plan | null): DatasetSize {
  if (!plan?.recipe) return DEFAULT_SIZE;
  return plan.recipe.size ?? (plan.slots.length > 16 ? "max" : "standard");
}

/** The type planned by composition rather than by axes. */
const COMPOSED_TYPE = "character";

/** The style field the caption API still requires; the family decides the actual form. */
const CAPTION_STYLE = "natural_language";

type Busy = "writing" | "starting" | "stopping" | "retrying" | "continuing" | null;

/**
 * Where a failed action's message sits: beside the control that failed (apps/lora-studio/web/
 * CLAUDE.md "Error placement"). `header` under the page's primary action, `bar` in the
 * phase bar, `tile` in the drawer of the tile it names.
 */
const CONTINUE_BLOCKER_ID = "dataset-continue-blocker";

type ErrorPlace = "header" | "bar" | "tile";
type StageError = { cause: unknown; fallback: MessageKey; place: ErrorPlace; tileKey?: string; retry?: () => void };

export type DatasetStageProps = {
  workflow: WorkflowDetail;
  refresh: () => Promise<void>;
  applyWorkflow: (updated: Workflow) => void;
  setSaveState: (state: SaveState) => void;
};

/**
 * The Dataset stage: one
 * card with a bar per phase over one gallery, Compose → Instructions → Generating →
 * Review, and one primary action that moves it on. The phase lives in `?phase=`, the
 * open tile in `?image=` and the Advanced panel in `?advanced=1`
 * (contracts/ui-routes.md).
 */
export function DatasetStage({ workflow, refresh, applyWorkflow, setSaveState }: DatasetStageProps) {
  const router = useRouter();
  const { confirm } = useConfirm();
  const [phaseParam, setPhaseParam] = useUrlState("phase");
  const [imageParam, setImageParam] = useUrlState("image");
  // The open tile is mirrored in state. The router applies an address change in a React
  // transition, which `flushSync` cannot hurry, so a view transition's "after" snapshot
  // would miss the drawer. The mirror follows the address whenever it changes (Back).
  const [imageKey, setImageKeyNow] = useState(imageParam);
  const [imageParamSeen, setImageParamSeen] = useState(imageParam);
  if (imageParam !== imageParamSeen) {
    setImageParamSeen(imageParam);
    setImageKeyNow(imageParam);
  }
  const setImageKey = (key: string | null, options?: { history?: "push" | "replace" }) => {
    setImageKeyNow(key);
    setImageParam(key, options);
  };
  // Below `lg` the drawer is a modal sheet: opening it takes a history entry, so Back
  // closes the sheet instead of leaving the stage.
  const asSheet = !useMediaQuery(DESKTOP_QUERY);
  const sheetEntry = useRef(false);
  // The tile that opened the drawer, so closing it can hand focus back there.
  const drawerOpener = useRef<HTMLElement | null>(null);
  // An instruction edited in the drawer and not yet used: closing would drop it.
  const drawerDirty = useRef(false);
  const onDrawerDirty = useCallback((dirty: boolean) => {
    drawerDirty.current = dirty;
  }, []);
  async function mayLeaveDrawer(): Promise<boolean> {
    if (!drawerDirty.current) return true;
    return confirm({
      title: t("dataset.discard_instruction_confirm"),
      confirmLabel: t("dataset.discard"),
      cancelLabel: t("dataset.keep_editing"),
    });
  }
  function hideDrawer() {
    // A failure the creator has seen in the drawer goes with it; one that arrives after
    // it closes still lands in the bar.
    setError((current) => (current?.place === "tile" ? null : current));
    if (sheetEntry.current) {
      sheetEntry.current = false;
      router.back();
    } else if (asSheet) {
      setImageKey(null);
    } else {
      // On a desktop the picture shrinks back into the tile that opened it.
      travelImage(drawerImage(), () => tileImage(drawerOpener.current), () => setImageKey(null));
    }
  }
  async function closeDrawer() {
    if (!(await mayLeaveDrawer())) return;
    hideDrawer();
    const opener = drawerOpener.current;
    setTimeout(() => opener?.isConnected && opener.focus(), 0);
  }
  async function selectTile(key: string) {
    if (key !== imageKey && imageKey && !(await mayLeaveDrawer())) return;
    if (key === imageKey) {
      hideDrawer();
      return;
    }
    drawerOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (imageKey) setError((current) => (current?.place === "tile" ? null : current));
    if (asSheet && !imageKey) {
      sheetEntry.current = true;
      setImageKey(key, { history: "push" });
    } else if (!asSheet && !imageKey) {
      // On a desktop the picked picture grows from its tile into the drawer. Moving to
      // another tile while the drawer is open swaps the picture in place, with no travel.
      travelImage(tileImage(drawerOpener.current), drawerImage, () => setImageKey(key));
    } else {
      setImageKey(key);
    }
  }
  // Back (or anything else) that clears `?image=` ends the sheet's own history entry.
  useEffect(() => {
    if (!imageKey) sheetEntry.current = false;
  }, [imageKey]);
  const [advancedParam, setAdvancedParam] = useUrlState("advanced");
  const [plan, setPlan] = useState<Plan | null>(workflow.plan);
  const [focus, setFocus] = useState(workflow.plan?.recipe?.focus ?? DEFAULT_FOCUS);
  const [size, setSize] = useState<DatasetSize>(() => sizeOfPlan(workflow.plan));
  const [axesCatalog, setAxesCatalog] = useState<AxesCatalog | null>(null);
  const [axesDraft, setAxesDraft] = useState<PlanAxis[]>(() => initialAxesDraft(workflow.plan, workflow.type));
  const [busy, setBusy] = useState<Busy>(null);
  // Which split button opened the guidance dialog, so focus can go back to it on close.
  const [guidanceFrom, setGuidanceFrom] = useState<"write" | "regenerate" | null>(null);
  const writeButton = useRef<SplitButtonHandle>(null);
  const regenerateButton = useRef<SplitButtonHandle>(null);
  // Reset all also writes; only a write that keeps the edits shows on Regenerate all.
  const [writingResets, setWritingResets] = useState(false);
  // Set when Continue is pressed while something blocks it; the notice then shows the
  // current reason until nothing blocks it any more.
  const [blockerShown, setBlockerShown] = useState(false);
  const [busyKeys, setBusyKeys] = useState<ReadonlySet<string>>(new Set());
  /**
   * Images sent back to the worker, by the version they showed when sent. The request
   * returns before the list is re-read, so without this the tile would show the old
   * picture in between and then start loading again.
   */
  const [resubmitted, setResubmitted] = useState<ReadonlyMap<string, { itemId: string; versionId: string | null }>>(
    new Map(),
  );
  const [error, setError] = useState<StageError | null>(null);
  const [showCaptions, setShowCaptions] = useState(true);
  /** A caption request this screen sent and is waiting on. */
  const [captionRequest, setCaptionRequest] = useState(false);
  const firstPlanStarted = useRef(false);

  const composed = workflow.type === COMPOSED_TYPE;
  const uploaded = workflow.sourceMode === "upload_dataset";
  const noReferences = !uploaded && workflow.references.length === 0;

  // A caption job outlives a request that timed out, so polling follows the job too.
  const [captionJobSeen, setCaptionJobSeen] = useState(false);
  const { status, items, jobs, error: loadError, isStale: itemsStale, reload } = useDatasetItems(workflow.id, {
    pollWhile: busy === "starting" || captionRequest || captionJobSeen,
  });
  // The header's jobs menu reloads after each submit below, so new work is listed at once.
  const { reload: reloadJobs } = useJobsInFlight();
  const captionJob = runningCaptionJob(jobs);
  if (Boolean(captionJob) !== captionJobSeen) setCaptionJobSeen(Boolean(captionJob));
  const captioning = captionRequest || Boolean(captionJob);
  // Stored items from the last visit draw the tiles, but nothing is decided on them:
  // the automatic caption run and the phase correction wait for the fresh list.
  const loaded = status === "ready" && !itemsStale;
  // The LoRA itself may be the stored copy too (StudioShell); the first plan waits for it.
  const storedOnScreen = useStaleHeld() || itemsStale;
  const itemCount = loaded ? items.length : workflow.itemSummary.total;
  const hasItems = itemCount > 0;
  const { byStatus } = workflow.itemSummary;
  // Until the items arrive, the LoRA's own counts say whether anything is generating, so
  // the screen never offers Review over images still being made.
  const generating =
    busy === "starting" ||
    (loaded
      ? runningBatch(jobs)
      : (byStatus.generating ?? 0) + (byStatus.pending ?? 0) > 0);

  const phase = resolvePhase(
    phaseParam,
    derivePhase({
      sourceMode: workflow.sourceMode,
      plan,
      itemSummary: { ...workflow.itemSummary, total: itemCount },
      generating,
    }),
    workflow.sourceMode,
  );
  // An address naming a phase the data does not allow is put right without a history
  // entry (contracts/ui-routes.md). Only fresh data may correct it: a stored LoRA from
  // before the plan was written would send a reload back to Compose, and the earlier
  // phase would then win over the fresh plan.
  useEffect(() => {
    if (loaded && !storedOnScreen && phaseParam && phaseParam !== phase) setPhaseParam(phase);
  }, [loaded, storedOnScreen, phase, phaseParam, setPhaseParam]);

  /** A failed save: the header's saved state says so, and the message sits by its control. */
  const failSave = useCallback(
    (fallback: MessageKey, place: ErrorPlace) => (cause: unknown) => {
      setSaveState("error");
      setError({ cause, fallback, place });
    },
    [setSaveState],
  );

  // Animated where the browser can: a tile that stays keeps its place, the ones a change
  // adds or drops fade, so a re-band reads as movement rather than a repaint.
  //
  // A phase that follows from the new plan moves in the same update. A transition's update
  // runs a frame later, so a phase set beside it landed first, met the old plan, and the
  // correction below sent the address back (Write instructions stayed on Compose).
  const applyPlan = useCallback(
    (next: Plan, nextPhase?: DatasetPhase) => {
      setSaveState("saved");
      const update = () => {
        setPlan(next);
        if (nextPhase) setPhaseParam(nextPhase);
      };
      runViewTransition(update);
    },
    [setSaveState, setPhaseParam],
  );
  const composition = useComposition({ workflowId: workflow.id, onPlan: applyPlan, onError: failSave("dataset.plan_error", "bar") });

  // Settings owns each type's axis menus; the built-in catalogue serves until it loads.
  useEffect(() => {
    if (composed) return;
    let live = true;
    getSettings()
      .then((settings) => {
        if (live) setAxesCatalog(normalizeAxesCatalog(settings.defaults.axes_catalog));
      })
      .catch(() => null);
    return () => {
      live = false;
    };
  }, [composed]);
  const catalog = useMemo(() => catalogAxesForType(workflow.type, axesCatalog), [workflow.type, axesCatalog]);

  // A first visit has no plan: compose one at the default, or save the type's default
  // axes, so the gallery can draw and the Advanced panel knows its default.
  useEffect(() => {
    if (storedOnScreen || plan || hasItems || noReferences || uploaded || firstPlanStarted.current) return;
    firstPlanStarted.current = true;
    setSaveState("saving");
    void (composed ? composition.compose(DEFAULT_FOCUS) : composition.saveAxes(axesDraft)).then(refresh);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- first-visit side effect
  }, [storedOnScreen, plan, hasItems, noReferences, uploaded]);

  const plannedSlots = plan?.slots ?? [];
  const slots = phase === "compose" && !composed ? plannedFromAxes(axesDraft) : plannedSlots;
  // A resubmitted image is settled once the list shows it waiting or on a new version.
  const settled = [...resubmitted].filter(([, { itemId, versionId }]) => {
    const item = items.find((candidate) => candidate.id === itemId);
    return !item || isWaiting(item) || item.currentVersionId !== versionId || item.status === "failed";
  });
  if (settled.length > 0) {
    setResubmitted((current) => {
      const next = new Map(current);
      for (const [key] of settled) next.delete(key);
      return next;
    });
  }

  const entries = galleryEntries(
    slots,
    phase === "generating" || phase === "review" ? items : [],
  );
  const selected = entries.find((entry) => entry.key === imageKey) ?? null;
  // A phone's sheet stays mounted, closed, after it is dismissed, so Radix can play its
  // drop before removing it. Each opening counts up, so the next one starts fresh rather
  // than reopening the closed sheet with its old field values.
  const [shownDrawer, setShownDrawer] = useState({ key: selected?.key ?? null, opening: 0 });
  const [leavingDrawer, setLeavingDrawer] = useState<{ key: string; opening: number } | null>(null);
  if ((selected?.key ?? null) !== shownDrawer.key) {
    setLeavingDrawer(asSheet && shownDrawer.key ? { key: shownDrawer.key, opening: shownDrawer.opening } : null);
    setShownDrawer({ key: selected?.key ?? null, opening: shownDrawer.opening + 1 });
  }
  const leaving = !selected && leavingDrawer ? (entries.find((entry) => entry.key === leavingDrawer.key) ?? null) : null;
  const drawerEntry = selected ?? (asSheet ? leaving : null);
  const renderable = plannedSlots.filter((slot) => !slot.skipped && !slot.needsInstruction).length;
  // Before writing, every planned image still owes its instruction, so Compose counts
  // what is planned; later phases count what will actually render.
  const imageCount = phase === "compose" ? (composed ? plannedCount(plannedSlots) : productImageCount(axesDraft)) : renderable;
  // A character's first plan is composed on arrival; until it lands there is no count.
  const planPending = phase === "compose" && composed && !plan;
  const editedCount = plannedSlots.filter((slot) => slot.handEdited).length;
  const counts = countItems(items);
  const progress = generationProgress(items);
  const now = useNow(RAMP_UP_CLOCK_MS);
  const rampUp = generationRampUp(jobs, now);
  const advancedOpen = advancedParam === "1";

  function handleFocus(next: number) {
    setFocus(next);
    setSaveState("saving");
    void composition.compose(next, size);
  }

  function handleSize(next: DatasetSize) {
    setSize(next);
    setSaveState("saving");
    void composition.compose(focus, next);
  }

  async function saveClothing(patch: UpdateWorkflowInput) {
    setSaveState("saving");
    setError(null);
    try {
      applyWorkflow(await updateWorkflow(workflow.id, patch));
      setSaveState("saved");
      return true;
    } catch (cause) {
      setSaveState("error");
      setError({ cause, fallback: "start.save_error", place: "header" });
      return false;
    }
  }

  function handleAxes(next: PlanAxis[]) {
    setAxesDraft(next);
    setSaveState("saving");
    void composition.saveAxes(next);
  }

  /**
   * One of the stage's actions. The busy state sits on the button that started it; only
   * a real save (`saves`) moves the header's saved state, so starting, stopping or moving
   * on never reads as "Saving…". A failure keeps the action so its message can offer
   * Try again.
   */
  async function run(
    nextBusy: Busy,
    fallback: MessageKey,
    action: () => Promise<void>,
    { place, saves = false }: { place: ErrorPlace; saves?: boolean },
  ) {
    const again = () => void run(nextBusy, fallback, action, { place, saves });
    setBusy(nextBusy);
    setError(null);
    if (saves) setSaveState("saving");
    try {
      await action();
      if (saves) setSaveState("saved");
    } catch (cause) {
      if (saves) setSaveState("error");
      setError({ cause, fallback, place, retry: again });
    } finally {
      setBusy(null);
    }
  }

  const write = (preserveHandEdited: boolean, guidance?: string) => {
    setWritingResets(!preserveHandEdited);
    return run("writing", "dataset.write_error", async () => {
      // The axes being shown are what gets written for, whatever is still saving.
      if (!composed) await updatePlanSettings(workflow.id, { axes: axesDraft, image_count: productImageCount(axesDraft) });
      applyPlan(await generatePlan(workflow.id, { preserveHandEdited, guidance }), "instructions");
      // Rendered images carry their instruction, so an expanded dataset re-reads them.
      if (hasItems) reload();
    }, { place: phase === "compose" ? "header" : "bar" });
  };

  async function handleResetAll() {
    const confirmed = await confirm({
      title: tCount("dataset.reset_all_confirm", editedCount),
      body: t("dataset.reset_all_body"),
      confirmLabel: tCount("dataset.reset_all_action", editedCount),
    });
    if (!confirmed) return;
    await write(false);
  }

  const generate = () =>
    run("starting", "dataset.generate_error", async () => {
      setPhaseParam("generating");
      applyWorkflow(await updateWorkflow(workflow.id, { current_step: "review" }));
      try {
        await expandWorkflow(workflow.id);
      } catch (cause) {
        if (!(cause instanceof ApiError && cause.code === "ALREADY_EXPANDED")) throw cause;
      }
      reload();
      reloadJobs();
      await refresh();
    }, { place: "header" });

  const stop = () =>
    run("stopping", "dataset.stop_error", async () => {
      await Promise.all(runningGeneration(jobs).map((job) => terminateJob(job.id)));
      reload();
      await refresh();
    }, { place: "header" });

  const retryFailed = () =>
    run("retrying", "dataset.retry_error", async () => {
      const failed = galleryEntries(plannedSlots, items).filter((entry) => entry.item?.status === "failed");
      const results = await Promise.allSettled(
        failed.map((entry) => regenerateItem(entry.item!.id, { instruction: instructionFor(entry) || undefined })),
      );
      reload();
      reloadJobs();
      const rejected = results.find((result) => result.status === "rejected");
      if (rejected?.status === "rejected") throw rejected.reason;
    }, { place: "bar" });

  /**
   * A caption run. It is its own state rather than `busy`, so only the bar shows it and
   * the drawer, tiles and Retry stay usable while captions are written.
   */
  async function captionRun(action: () => Promise<void>) {
    const again = () => void captionRun(action);
    setCaptionRequest(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError({ cause, fallback: "dataset.captions_error", place: "bar", retry: again });
    } finally {
      setCaptionRequest(false);
      reload();
    }
  }

  const writeCaptions = () =>
    captionRun(async () => {
      await runCaptions(workflow.id, { style: CAPTION_STYLE, scope: "missing", overwrite_edited: false });
    });

  // Captions write themselves: whenever a finished image has none, which includes one
  // that a refine or regenerate just replaced. The key is the uncaptioned images and
  // their versions, so an image a run could not caption is not retried in a loop, and a
  // failed run waits for the creator's Write captions.
  const captionKey = (candidates: typeof items) =>
    candidates
      .filter((item) => item.status === "generated" && item.currentVersionId)
      .map((item) => `${item.id}:${item.currentVersionId}`)
      .join(",");
  const uncaptionedKey = captionKey(items.filter((item) => !hasCaption(item)));
  const autoCaptionedKey = useRef("");
  const captionRunFailed = error?.fallback === "dataset.captions_error";
  useEffect(() => {
    if (!loaded || captioning || captionRunFailed || !uncaptionedKey || uncaptionedKey === autoCaptionedKey.current) return;
    autoCaptionedKey.current = uncaptionedKey;
    void writeCaptions();
  });

  async function rewriteCaptions() {
    const confirmed = await confirm({
      title: tCount("dataset.rewrite_captions_confirm", counts.generated),
      body: t("dataset.rewrite_captions_body"),
      confirmLabel: tCount("dataset.rewrite_captions_action", counts.generated),
    });
    if (!confirmed) return;
    // The rewrite's own run captions the images it clears. Marked as already asked for,
    // so the automatic run does not post a second job when the request returns before
    // the job shows in the list.
    const clearedKey = captionKey(items);
    await captionRun(async () => {
      autoCaptionedKey.current = clearedKey;
      await Promise.all(items.map((item) => updateItem(item.id, { caption: "" })));
      reload();
      await runCaptions(workflow.id, { style: CAPTION_STYLE, scope: "missing", overwrite_edited: true });
    });
  }

  /** Shows what blocks Continue, and moves to the control that clears it, if there is one. */
  function showReviewBlocker() {
    setBlockerShown(true);
    const target =
      counts.failed > 0 ? "retry-failed" : counts.generating === 0 && counts.missingCaption > 0 ? "write-captions" : null;
    const control = target ? document.querySelector<HTMLElement>(`[data-blocker="${target}"]`) : null;
    control?.scrollIntoView?.({ block: "center" });
    control?.focus({ preventScroll: true });
  }

  const continueToTraining = () =>
    run("continuing", "dataset.continue_error", async () => {
      applyWorkflow(await updateWorkflow(workflow.id, { current_step: "targets" }));
      router.push(routes.studioStage(workflow.id, "train"), { viewTransition: true });
    }, { place: "header" });

  /** One tile's write: the busy state sits on that tile, never on the whole screen. */
  async function withTile(
    key: string,
    fallback: MessageKey,
    action: () => Promise<void>,
    { saves = true }: { saves?: boolean } = {},
  ) {
    const again = () => void withTile(key, fallback, action, { saves });
    setBusyKeys((current) => new Set(current).add(key));
    setError(null);
    if (saves) setSaveState("saving");
    try {
      await action();
      if (saves) setSaveState("saved");
    } catch (cause) {
      if (saves) setSaveState("error");
      setError({ cause, fallback, place: "tile", tileKey: key, retry: again });
    } finally {
      setBusyKeys((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  }

  async function removeEntry(entry: GalleryEntry) {
    if (entry.item) {
      const confirmed = await confirm({
        title: t("dataset.remove_image_confirm"),
        body: t("dataset.remove_image_body"),
        confirmLabel: t("dataset.remove_image"),
      });
      if (!confirmed) return;
      await withTile(entry.key, "dataset.save_error", async () => {
        await deleteItem(entry.item!.id);
        drawerDirty.current = false;
        hideDrawer();
        reload();
        await refresh();
      });
      return;
    }
    if (!entry.slot) return;
    const slotId = entry.slot.slotId;
    await withTile(entry.key, "dataset.save_error", async () => {
      // A composed slot can be dropped; an axis plan's combination is skipped instead.
      applyPlan(composed ? await removePlanSlot(workflow.id, slotId) : await setPlanSlotSkipped(workflow.id, slotId, true));
      drawerDirty.current = false;
      hideDrawer();
    });
  }

  /**
   * The failed action's message, where it belongs. A tile's failure whose drawer has
   * since closed falls back to the bar, so it is never lost.
   */
  function errorAt(place: ErrorPlace, tileKey?: string) {
    if (!error) return null;
    const lands =
      place === "tile"
        ? error.place === "tile" && error.tileKey === tileKey
        : place === "bar"
          ? error.place === "bar" || (error.place === "tile" && error.tileKey !== selected?.key)
          : error.place === place;
    if (!lands) return null;
    // A caption job still running on the server would be asked for twice by Try again.
    const retry = error.fallback === "dataset.captions_error" && captionJob ? undefined : error.retry;
    return <ActionError error={error.cause} fallbackKey={error.fallback} onRetry={retry} />;
  }

  const connections = useConnections();

  const continueBlocker =
    phase === "review" && (status === "ready" || status === "error")
      ? reviewBlocker({ loadFailed: status === "error", counts, progress })
      : null;
  // Adjusted during render (React's pattern for state derived from a change), so a
  // later blocker is not shown until Continue is pressed again.
  if (continueBlocker === null && blockerShown) setBlockerShown(false);

  const primary = (() => {
    // Progress is the bar's to show; the header offers only what can be done about it.
    if (phase === "generating") {
      return (
        <Button busy={busy === "stopping"} disabled={busy !== "stopping" && runningGeneration(jobs).length === 0} onClick={() => void stop()}>
          {t("dataset.stop_generating")}
        </Button>
      );
    }
    if (phase === "review" && counts.missingCaption > 0 && !connections.planner) {
      return <ConnectAction service={connections.plannerProvider} />;
    }
    if (phase === "review") {
      // While the images load nothing is known yet, so Continue keeps its own words.
      const blocker = continueBlocker;
      // Continue stays pressable while something blocks it: pressing it takes the creator
      // to what is missing (as on Subject). A disabled button labelled with the blocker
      // read as an action that could not be pressed.
      return (
        <>
          {blocker ? (
            <span id={CONTINUE_BLOCKER_ID} className="sr-only">
              {blocker}
            </span>
          ) : null}
          <Button
            variant="primary"
            busy={busy === "continuing"}
            disabled={busy !== "continuing" && (busy !== null || !loaded || captioning)}
            aria-describedby={blocker ? CONTINUE_BLOCKER_ID : undefined}
            onClick={() => (blocker ? showReviewBlocker() : void continueToTraining())}
          >
            {t("dataset.continue")}
          </Button>
        </>
      );
    }
    if (hasItems) {
      return (
        <Button variant="primary" onClick={() => setPhaseParam("review")}>
          {t("dataset.review_images")}
        </Button>
      );
    }
    if (phase === "compose" && planPending) {
      // The first plan is still being composed: no count is known, so nothing is refused yet.
      // The same split shape as below, so the header does not shift once the plan lands.
      return (
        <SplitButton variant="primary" disabled onClick={() => undefined} menuLabel={t("dataset.write_menu")} menu={null}>
          {t("dataset.write_instructions")}
        </SplitButton>
      );
    }
    if ((phase === "compose" || phase === "instructions") && !connections.planner && !plan?.slots.some((slot) => slot.instruction)) {
      return <ConnectAction service={connections.plannerProvider} />;
    }
    if (phase === "compose") {
      const tooMany = imageCount > MAX_DATASET_SIZE;
      // Training refuses a smaller dataset, so it is refused here, before any is made.
      const tooFew = imageCount < MIN_TRAINING_IMAGES;
      return (
        <SplitButton
          ref={writeButton}
          variant="primary"
          busy={busy === "writing"}
          disabled={busy !== "writing" && (busy !== null || composition.saving || noReferences || tooFew || tooMany)}
          onClick={() => void write(true)}
          menuLabel={t("dataset.write_menu")}
          menu={
            <MenuItem onSelect={() => setGuidanceFrom("write")}>{t("dataset.write_with_guidance")}</MenuItem>
          }
        >
          {/* The label stays put while busy, so the control keeps its width. */}
          {noReferences
            ? t("dataset.no_references")
            : tooMany
              ? t("dataset.too_many", { maximum: MAX_DATASET_SIZE })
              : tooFew
                ? t("dataset.too_few", { minimum: MIN_TRAINING_IMAGES })
                : t("dataset.write_instructions")}
        </SplitButton>
      );
    }
    if (!connections.runpod) return <ConnectAction service="runpod" />;
    // The count the bar will show once generation starts, reference photo included.
    const toGenerate = imagesToGenerate(plannedSlots);
    const tooFew = toGenerate < MIN_TRAINING_IMAGES;
    return (
      <Button
        variant="primary"
        busy={busy === "starting"}
        disabled={busy !== "starting" && (busy !== null || !plan || needsInstructions(plan) || tooFew)}
        onClick={() => void generate()}
      >
        {tooFew
          ? t("dataset.too_few", { minimum: MIN_TRAINING_IMAGES })
          : t("dataset.generate", { count: toGenerate, minutes: estimateJobMinutes(toGenerate) })}
      </Button>
    );
  })();

  const bar =
    phase === "compose" ? (
      <CompositionPhase
        composed={composed}
        focus={focus}
        onFocus={handleFocus}
        catalog={catalog}
        axes={axesDraft}
        onAxes={handleAxes}
        locked={hasItems || busy === "writing"}
        clothing={
          workflow.type === "character" ? (
            <ClothingChoice workflow={workflow} locked={hasItems} save={saveClothing} />
          ) : null
        }
      />
    ) : phase === "instructions" ? (
      <InstructionsPhase
        writing={busy === "writing"}
        regenerating={busy === "writing" && !writingResets}
        count={renderable}
        withPhoto={addsReferencePhoto(plannedSlots)}
        writtenFor={
          composed
            ? [t(focusLabelKey(focus)), t("dataset.clothing_summary", { choice: t(CLOTHING_LABEL_KEY[workflow.clothingMode]) })]
            : []
        }
        editedCount={editedCount}
        disabled={busy !== null || !connections.planner}
        onChangeComposition={hasItems ? undefined : () => setPhaseParam("compose", { history: "push" })}
        onRegenerateAll={() => void write(true)}
        onRegenerateWithGuidance={() => setGuidanceFrom("regenerate")}
        regenerateRef={regenerateButton}
        onResetAll={() => void handleResetAll()}
      />
    ) : phase === "generating" ? (
      <GenerationPhase progress={progress} bands={bandProgress(entries)} rampUp={rampUp} />
    ) : (
      <ReviewPhase
        count={items.length}
        rampUp={rampUp}
        failedCount={counts.failed}
        missingCaptions={counts.missingCaption}
        captionProgress={captioning ? { done: counts.captioned, total: counts.generated } : null}
        showCaptions={showCaptions}
        disabled={busy !== null || counts.generating > 0}
        retrying={busy === "retrying"}
        onRetryFailed={() => void retryFailed()}
        onShowCaptions={setShowCaptions}
        onWriteCaptions={() => void writeCaptions()}
        onRewriteCaptions={() => void rewriteCaptions()}
      />
    );

  const drawer = drawerEntry ? (
    <ImageDrawer
      key={`${drawerEntry.key}:${selected ? shownDrawer.opening : leavingDrawer?.opening}`}
      open={Boolean(selected)}
      entry={drawerEntry}
      phase={phase}
      triggerWord={workflow.triggerWord}
      busy={busyKeys.has(drawerEntry.key) || resubmitted.has(drawerEntry.key)}
      asSheet={asSheet}
      actionError={errorAt("tile", drawerEntry.key)}
      onDirtyChange={onDrawerDirty}
      canRemove={
        phase === "review"
          ? Boolean(drawerEntry.item)
          : phase === "generating"
            ? false
            : Boolean(drawerEntry.slot) && !hasItems && (phase === "instructions" || composed)
      }
      onClose={() => void closeDrawer()}
      onSaveInstruction={(text) =>
        void withTile(drawerEntry.key, "dataset.save_error", async () =>
          applyPlan(await updatePlanSlot(workflow.id, drawerEntry.slot!.slotId, text)),
        )
      }
      onRegenerateInstruction={() =>
        void withTile(
          drawerEntry.key,
          "dataset.write_error",
          async () => applyPlan(await regeneratePlanSlot(workflow.id, drawerEntry.slot!.slotId)),
          { saves: false },
        )
      }
      onSaveCaption={(text) =>
        void withTile(drawerEntry.key, "dataset.save_error", async () => {
          await updateItem(drawerEntry.item!.id, { caption: text });
          reload();
        })
      }
      onRegenerateImage={(instruction) =>
        void withTile(
          drawerEntry.key,
          drawerEntry.item?.status === "failed" ? "dataset.retry_image_error" : "dataset.regenerate_image_error",
          async () => {
            const { key, item: selectedItem } = drawerEntry;
            const item = selectedItem!;
            await regenerateItem(item.id, { instruction });
            setResubmitted((current) => new Map(current).set(key, { itemId: item.id, versionId: item.currentVersionId }));
            reload();
            reloadJobs();
          },
          { saves: false },
        )
      }
      onRefineImage={(refinement) =>
        void withTile(
          drawerEntry.key,
          "review.refine_error",
          async () => {
            const { key, item: selectedItem } = drawerEntry;
            const item = selectedItem!;
            await regenerateItem(item.id, { refinement });
            setResubmitted((current) => new Map(current).set(key, { itemId: item.id, versionId: item.currentVersionId }));
            reload();
            reloadJobs();
          },
          { saves: false },
        )
      }
      onRemove={() => void removeEntry(drawerEntry)}
    />
  ) : null;

  const needsItems = phase === "generating" || phase === "review";
  // Until the images arrive the bar has nothing true to say ("0 images"), so it waits.
  const showBar = !needsItems || status === "ready";
  const body =
    needsItems && status === "loading" ? (
      <SkeletonTiles count={Math.max(plannedSlots.length, 8)} />
    ) : needsItems && status === "error" ? (
      <ErrorState title={errorMessage(loadError, "dataset.load_error")} correlationId={errorCorrelationId(loadError)} onRetry={reload} />
    ) : planPending ? (
      <SkeletonTiles count={16} size="md" />
    ) : (
      <DatasetGallery
        entries={entries}
        phase={phase}
        composed={composed && isComposedPlan(plan)}
        triggerWord={workflow.triggerWord}
        showCaptions={showCaptions}
        // A caption run marks no tile: its progress is the bar's line, and the images
        // stay readable while it runs.
        busyKeys={busy === "writing" ? new Set(entries.map((entry) => entry.key)) : new Set([...busyKeys, ...resubmitted.keys()])}
        selectedKey={selected?.key ?? null}
        onSelect={(key) => void selectTile(key)}
      />
    );

  const headerError = errorAt("header");
  const empty = noReferences && !hasItems ? "dataset.no_references" : uploaded && status === "ready" && !hasItems ? "dataset.no_images" : null;

  return (
    // `minmax(0,1fr)` columns: a bare grid sizes its track to the widest child (the
    // slider), which pushed the card past a phone screen.
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <PageHeader
        title={t("dataset.title")}
        className="mb-0"
        // The empty state names the missing step and links to it; a dead primary above it
        // would only repeat the sentence.
        actions={
          empty ? undefined : (
            <StageMainAction>
              <div className="flex flex-wrap justify-end gap-2 max-lg:*:flex-1">{primary}</div>
            </StageMainAction>
          )
        }
      />
      {/* A header action's failure gets the content's full width: squeezed under the
          right-aligned buttons it read as a side note and wrapped into a narrow column. */}
      {headerError ? <Banner intent="bad">{headerError}</Banner> : null}
      {/* Not every blocker has a control to move to (too few images, still generating),
          so the reason itself has to be visible: a press with no visible answer read as a
          button that did not work. */}
      {blockerShown && continueBlocker ? (
        <Banner intent="warn" role="status">
          {continueBlocker}
        </Banner>
      ) : null}
      {empty ? (
        <EmptyState
          icon={ImagePlus}
          title={t(empty)}
          action={
            <Button asChild>
              <Link href={routes.studioStage(workflow.id, "subject")}>{t("dataset.to_subject")}</Link>
            </Button>
          }
        />
      ) : (
        <SplitWithDrawer drawer={drawer} overlay>
          <Card asChild>
            <section className="grid grid-cols-[minmax(0,1fr)] gap-3" aria-busy={busy !== null || undefined}>
              {showBar ? (
                // While the drawer floats over the card's right side, the bar keeps its
                // controls clear of it.
                <Inset className={cn("grid gap-3 py-(--box-padding)", drawer && "lg:pr-[calc(var(--drawer-width)+var(--spacing-3))]")}>
                  {bar}
                  {phase === "compose" || phase === "instructions" ? (
                    <Disclosure
                      summary={t("dataset.advanced")}
                      open={advancedOpen}
                      onOpenChange={(open) => setAdvancedParam(open ? "1" : null)}
                      className="border-t-[0px] pt-[0px]"
                    >
                      <PlannerAdvanced
                        plannerPrompt={plan?.plannerPrompt ?? null}
                        plannerPromptDefault={workflow.plan?.plannerPromptDefault ?? null}
                        typeLabel={workflowTypeLabel(workflow.type)}
                        disabled={busy !== null}
                        effort={
                          composed && phase === "compose" ? (
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-200 font-medium">{t("composition.size_label")}</span>
                              <SegmentedControl
                                label={t("composition.size_label")}
                                options={DATASET_SIZES.map((candidate) => ({ value: candidate, label: t(SIZE_LABEL_KEY[candidate]) }))}
                                value={size}
                                disabled={hasItems || busy === "writing"}
                                onValueChange={handleSize}
                              />
                            </div>
                          ) : null
                        }
                        onSave={(text) =>
                          void run(null, "dataset.save_error", async () => applyPlan(await updatePlannerPrompt(workflow.id, text)), {
                            place: "bar",
                            saves: true,
                          })
                        }
                      />
                    </Disclosure>
                  ) : null}
                  {errorAt("bar")}
                </Inset>
              ) : null}
              {body}
            </section>
          </Card>
        </SplitWithDrawer>
      )}
      {guidanceFrom ? (
        <WriteGuidanceDialog
          workflowId={workflow.id}
          submitLabel={t(guidanceFrom === "write" ? "dataset.write_instructions" : "dataset.regenerate_all")}
          onClose={() => setGuidanceFrom(null)}
          onWrite={(guidance) => {
            setGuidanceFrom(null);
            void write(true, guidance);
          }}
          // The menu item that opened the dialog is gone. A sent form returns to the main
          // half, which shows the write in progress; a cancelled one returns to the chevron.
          returnFocusTo={(submitted) => {
            const opener = (guidanceFrom === "write" ? writeButton : regenerateButton).current;
            return submitted ? opener?.mainButton() : opener?.menuButton();
          }}
        />
      ) : null}
    </div>
  );
}
