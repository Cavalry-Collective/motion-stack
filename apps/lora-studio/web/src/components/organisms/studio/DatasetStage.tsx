import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ImagePlus } from "lucide-react";

import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { Inset } from "@/components/atoms/Inset";
import { useConfirm } from "@/components/molecules/ConfirmDialog";
import { Disclosure } from "@/components/molecules/Disclosure";
import { EmptyState } from "@/components/molecules/EmptyState";
import { ActionError } from "@/components/molecules/ActionError";
import { Banner } from "@/components/molecules/Banner";
import { ErrorState } from "@/components/molecules/ErrorState";
import { useToast } from "@/components/molecules/Toast";
import { SkeletonTiles } from "@/components/molecules/SkeletonGroup";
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
import { deleteItem, expandWorkflow, regenerateItem, runCaptions } from "@/services/dataset";
import { terminateJob } from "@/services/jobs";
import { getSettings } from "@/services/settings";
import type { AxesCatalog } from "@/services/settings";
import {
  generatePlan,
  regeneratePlanSlot,
  removePlanSlot,
  setPlanSlotSkipped,
  updatePlanSettings,
  updatePlannerPrompt,
  updatePlanSlot,
  updateWorkflow,
} from "@/services/workflows";
import type { Plan, PlanAxis, UpdateWorkflowInput, Workflow, WorkflowDetail } from "@/services/workflows";
import { useJobsInFlight } from "@/store/jobs";

import { isComposedPlan, needsInstructions, plannedCount } from "../wizard/composition-model";
import { countItems, hasCaption, runningCaptionJob } from "../wizard/dataset-model";
import {
  MAX_DATASET_SIZE,
  catalogAxesForType,
  initialAxesDraft,
  normalizeAxesCatalog,
  plannedImageCount,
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
import { DatasetGallery, tileOpenId } from "./DatasetGallery";
import {
  MIN_TRAINING_IMAGES,
  bandProgress,
  galleryEntries,
  generationProgress,
  generationRampUp,
  addsReferencePhoto,
  focusAfterRemoval,
  imagesToGenerate,
  runningBatch,
  instructionFor,
  isReferencePhoto,
  isStopped,
  isWaiting,
  likenessCheck,
  plannedFromAxes,
  resolvePhase,
  reviewBlocker,
  runningGeneration,
} from "./dataset-stage-model";
import type { GalleryEntry } from "./dataset-stage-model";
import { GenerateActions } from "./GenerateActions";
import { GenerationPhase } from "./GenerationPhase";
import { ImageDrawer } from "./ImageDrawer";
import type { DrawerEdits } from "./ImageDrawer";
import { drawerImage, tileImage, travelImage } from "./image-travel";
import { InstructionsPhase } from "./InstructionsPhase";
import { STICKY_STAGE_HEADER, StageMainAction } from "./StageMainAction";
import { PlannerAdvanced } from "./PlannerAdvanced";
import { ReviewPhase, SelectionActions } from "./ReviewPhase";
import { derivePhase } from "./stage-model";
import type { DatasetPhase } from "./stage-model";
import { useComposition } from "./use-composition";
import { WriteGuidanceDialog } from "./WriteGuidanceDialog";

/** How often the "waiting for a GPU" time ticks between polls. */
const RAMP_UP_CLOCK_MS = 1000;
/** The type planned by composition rather than by axes. */
const COMPOSED_TYPE = "character";

/** The style field the caption API still requires; the family decides the actual form. */
const CAPTION_STYLE = "natural_language";

type Busy = "writing" | "starting" | "stopping" | "retrying" | "continuing" | null;
/** What a write of the shot prompts is for: to generate straight after, or a rewrite. */
type WritingFor = "generate" | "rewrite";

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
  // A Back or other address change that would close a dirty drawer is held until the
  // creator answers. `null` is a real destination: the address cleared `?image=`.
  const [heldLeave, setHeldLeave] = useState<string | null | undefined>(undefined);
  const [drawerEdits, setDrawerEdits] = useState<DrawerEdits>({ instruction: false, refinement: false });
  const [allowLeave, setAllowLeave] = useState(false);
  const [restoringImage, setRestoringImage] = useState(false);
  const drawerEditsNow = useRef(drawerEdits);
  const editsDirty = drawerEdits.instruction || drawerEdits.refinement;
  if (restoringImage && imageParam === imageKey) setRestoringImage(false);
  if (imageParam !== imageParamSeen && !restoringImage) {
    const leavingOpenDrawer = Boolean(imageKey) && imageParam !== imageKey && editsDirty && !allowLeave;
    if (leavingOpenDrawer) {
      if (heldLeave === undefined) setHeldLeave(imageParam);
    } else {
      setImageParamSeen(imageParam);
      setImageKeyNow(imageParam);
      if (heldLeave !== undefined) setHeldLeave(undefined);
      if (allowLeave) setAllowLeave(false);
    }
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
  // Text in the drawer that nothing has used yet. Closing would drop it.
  const onDrawerDirty = useCallback((edits: DrawerEdits) => {
    drawerEditsNow.current = edits;
    setDrawerEdits(edits);
  }, []);
  function discardTitle(): string {
    return drawerEditsNow.current.refinement
      ? t("dataset.discard_typed_confirm")
      : t("dataset.discard_instruction_confirm");
  }
  async function mayLeaveDrawer(): Promise<boolean> {
    if (!drawerEditsNow.current.instruction && !drawerEditsNow.current.refinement) return true;
    const ok = await confirm({
      title: discardTitle(),
      confirmLabel: t("dataset.discard"),
      cancelLabel: t("dataset.keep_editing"),
    });
    if (ok) setAllowLeave(true);
    return ok;
  }
  useEffect(() => {
    if (heldLeave === undefined) return;
    const destination = heldLeave;
    let cancel = false;
    void (async () => {
      const ok = await confirm({
        title: drawerEditsNow.current.refinement
          ? t("dataset.discard_typed_confirm")
          : t("dataset.discard_instruction_confirm"),
        confirmLabel: t("dataset.discard"),
        cancelLabel: t("dataset.keep_editing"),
      });
      if (cancel) return;
      if (ok) {
        setAllowLeave(true);
        const cleared = { instruction: false, refinement: false };
        drawerEditsNow.current = cleared;
        setDrawerEdits(cleared);
        setImageParamSeen(destination);
        setImageKeyNow(destination);
        setHeldLeave(undefined);
      } else if (imageKey) {
        setRestoringImage(true);
        setHeldLeave(undefined);
        setImageParam(imageKey, { history: "push" });
      }
    })();
    return () => {
      cancel = true;
    };
  }, [heldLeave, confirm, imageKey, setImageParam]);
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
  async function selectTile(picked: string) {
    if (picked !== imageKey && imageKey && !(await mayLeaveDrawer())) return;
    // A slot removal still open to Undo is sent first, since it renumbers the slots, and
    // the picked tile is followed to its new id.
    let key = picked;
    if (pendingSlotRemovals.current.size > 0) {
      try {
        key = (await commitSlotRemovals())(picked);
      } catch (cause) {
        setError({ cause, fallback: "dataset.save_error", place: "bar" });
        return;
      }
    }
    if (key === imageKey) {
      if (!(await mayLeaveDrawer())) return;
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
  const [axesCatalog, setAxesCatalog] = useState<AxesCatalog | null>(null);
  const [axesDraft, setAxesDraft] = useState<PlanAxis[]>(() => initialAxesDraft(workflow.plan, workflow.type));
  const [busy, setBusy] = useState<Busy>(null);
  const [guidanceOpen, setGuidanceOpen] = useState(false);
  const rewriteButton = useRef<HTMLButtonElement>(null);
  const [writingFor, setWritingFor] = useState<WritingFor | null>(null);
  // Images ticked in Review, by gallery key.
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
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
  /** A caption request this screen sent and is waiting on. */
  const [captionRequest, setCaptionRequest] = useState(false);
  const firstPlanStarted = useRef(false);
  /**
   * A removed review image stays in the gallery, gray, until Restore. The delete waits
   * for Continue to train, or for leaving the stage. The toast's Undo puts that batch
   * back; closing the toast does not delete it.
   */
  const [hiddenIds, setHiddenIds] = useState<ReadonlySet<string>>(new Set());
  const pendingRemovals = useRef(new Map<number, string[]>());
  const nextRemoval = useRef(0);
  /**
   * Planned images removed before anything is generated wait on Undo the same way. Slot
   * ids renumber when one is deleted, so every pending batch is deleted together, and
   * before any other change to the plan is sent.
   */
  const [hiddenSlotIds, setHiddenSlotIds] = useState<ReadonlySet<string>>(new Set());
  const pendingSlotRemovals = useRef(new Map<number, { slotIds: string[]; dismiss: () => void }>());
  /** A tile whose Open button takes focus once a removal has been drawn; null for the gallery itself. */
  const focusAfterRemove = useRef<{ key: string | null } | null>(null);
  const gallerySection = useRef<HTMLElement>(null);
  const showToast = useToast();

  const composed = workflow.type === COMPOSED_TYPE;
  const uploaded = workflow.sourceMode === "upload_dataset";
  const noReferences = !uploaded && workflow.references.length === 0;

  // A caption job outlives a request that timed out, so polling follows the job too.
  const [captionJobSeen, setCaptionJobSeen] = useState(false);
  const {
    status,
    items: listedItems,
    jobs,
    error: loadError,
    isStale: itemsStale,
    reload,
  } = useDatasetItems(workflow.id, {
    pollWhile: busy === "starting" || captionRequest || captionJobSeen,
  });
  // Set-aside images, and ones deleted but not yet gone from the list, stay out of the
  // counts. The gallery still draws a set-aside photo, gray.
  const items = useMemo(() => listedItems.filter((item) => !hiddenIds.has(item.id)), [listedItems, hiddenIds]);
  // The header's jobs menu reloads after each submit below, so new work is listed at once.
  const { reload: reloadJobs } = useJobsInFlight();
  // The header's list polls slowly, so when jobs this screen follows end, it is asked
  // again at once rather than reporting them as queued until its next poll.
  const runningJobCount = runningGeneration(jobs).length;
  const lastRunningJobCount = useRef(runningJobCount);
  useEffect(() => {
    if (runningJobCount < lastRunningJobCount.current) reloadJobs();
    lastRunningJobCount.current = runningJobCount;
  }, [runningJobCount, reloadJobs]);
  const captionJob = runningCaptionJob(jobs);
  if (Boolean(captionJob) !== captionJobSeen) setCaptionJobSeen(Boolean(captionJob));
  const captioning = captionRequest || Boolean(captionJob);
  // Stored items from the last visit draw the tiles, but nothing is decided on them:
  // the automatic caption run and the phase correction wait for the fresh list.
  const loaded = status === "ready" && !itemsStale;
  // The LoRA itself may be the stored copy too (StudioShell); the first plan waits for it.
  const storedOnScreen = useStaleHeld() || itemsStale;
  // The listed count, removals included: the phase must not fall back to Compose while
  // a removal can still be undone.
  const itemCount = loaded ? listedItems.length : workflow.itemSummary.total;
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
    void (composed ? composition.compose() : composition.saveAxes(axesDraft)).then(refresh);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- first-visit side effect
  }, [storedOnScreen, plan, hasItems, noReferences, uploaded]);

  // A slot removed and still open to Undo is drawn and counted as gone.
  const plannedSlots = (plan?.slots ?? []).filter((slot) => !hiddenSlotIds.has(slot.slotId));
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

  // A set-aside photo stays in the gallery so it can be restored. Counts use `items`.
  const entries = galleryEntries(slots, phase === "generating" || phase === "review" ? listedItems : []);
  const referencePhoto = entries.find(isReferencePhoto) ?? null;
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
  const imageCount = phase === "compose" ? (composed ? plannedCount(plannedSlots) : plannedImageCount(axesDraft, workflow.effort)) : renderable;
  // A character's first plan is composed on arrival; until it lands there is no count.
  const planPending = phase === "compose" && composed && !plan;
  const editedCount = plannedSlots.filter((slot) => slot.handEdited).length;
  const counts = countItems(items);
  const stoppedCount = items.filter(isStopped).length;
  const progress = generationProgress(items);
  const now = useNow(RAMP_UP_CLOCK_MS);
  const rampUp = generationRampUp(jobs, now);
  const advancedOpen = advancedParam === "1";

  async function saveClothing(patch: UpdateWorkflowInput) {
    setSaveState("saving");
    setError(null);
    try {
      await commitSlotRemovals();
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
    void commitSlotRemovals().then(
      () => composition.saveAxes(next),
      (cause: unknown) => failSave("dataset.save_error", "bar")(cause),
    );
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
      await commitSlotRemovals();
      await action();
      if (saves) setSaveState("saved");
    } catch (cause) {
      if (saves) setSaveState("error");
      setError({ cause, fallback, place, retry: again });
    } finally {
      setBusy(null);
    }
  }

  /** Writes the shot prompts and answers the plan they were written into. */
  async function writePrompts(preserveHandEdited: boolean, guidance?: string): Promise<Plan> {
    // The axes being shown are what gets written for, whatever is still saving.
    if (!composed) await updatePlanSettings(workflow.id, { axes: axesDraft, image_count: plannedImageCount(axesDraft, workflow.effort) });
    return generatePlan(workflow.id, { preserveHandEdited, guidance });
  }

  /** Rewrite shot prompts…: write, then stop on the prompts to read them. */
  const write = (purpose: "rewrite", preserveHandEdited: boolean, guidance?: string) => {
    setWritingFor(purpose);
    return run("writing", "dataset.write_error", async () => {
      applyPlan(await writePrompts(preserveHandEdited, guidance), "instructions");
      // Rendered images carry their instruction, so an expanded dataset re-reads them.
      if (hasItems) reload();
    }, { place: "bar" });
  };

  /** Starts the images from prompts that are written. */
  async function startGenerating() {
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
  }

  /**
   * Generate dataset: one press writes the shot prompts when they are not written yet,
   * then starts the images. A write that leaves prompts missing, or too few images to
   * train on, stops on the prompts instead, where the reason is shown.
   */
  async function generateDataset() {
    const again = () => void generateDataset();
    if (!plan || needsInstructions(plan)) {
      setWritingFor("generate");
      setBusy("writing");
      setError(null);
      let written: Plan;
      try {
        await commitSlotRemovals();
        written = await writePrompts(true);
      } catch (cause) {
        setBusy(null);
        setError({ cause, fallback: "dataset.write_error", place: "bar", retry: again });
        return;
      }
      if (needsInstructions(written) || imagesToGenerate(written.slots) < MIN_TRAINING_IMAGES) {
        setBusy(null);
        applyPlan(written, "instructions");
        return;
      }
      applyPlan(written);
    }
    await run("starting", "dataset.generate_error", startGenerating, { place: "bar" });
  }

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

  const continueToTraining = () =>
    run("continuing", "dataset.continue_error", async () => {
      // Training zips what the server holds, so a removal still open to Undo lands first.
      await Promise.all([...pendingRemovals.current.keys()].map((batch) => deleteRemoval(batch)));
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
      await commitSlotRemovals();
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

  /**
   * Deletes one batch still waiting. Continue calls this; closing the toast does not.
   * A batch already undone or restored is skipped, so it cannot be deleted twice. A
   * failed delete shows the images again and says so in the bar.
   */
  async function deleteRemoval(batch: number) {
    const ids = pendingRemovals.current.get(batch);
    if (!ids) return;
    pendingRemovals.current.delete(batch);
    try {
      await Promise.all(ids.map((id) => deleteItem(id)));
    } catch (cause) {
      setHiddenIds((current) => new Set([...current].filter((id) => !ids.includes(id))));
      setError({ cause, fallback: "dataset.remove_error", place: "bar" });
    } finally {
      reload();
      void refresh();
    }
  }

  function undoRemoval(batch: number) {
    const ids = pendingRemovals.current.get(batch);
    if (!ids) return;
    pendingRemovals.current.delete(batch);
    setHiddenIds((current) => new Set([...current].filter((id) => !ids.includes(id))));
  }

  /**
   * Focus moves to the next tile, the one before these when they were last, or the gallery
   * when none is left, rather than dropping to the top of the page. The photos stay, gray.
   */
  function handOffFocus(removed: GalleryEntry[]) {
    const keys = new Set(removed.map((entry) => entry.key));
    if (imageKey && keys.has(imageKey)) {
      const cleared = { instruction: false, refinement: false };
      drawerEditsNow.current = cleared;
      setDrawerEdits(cleared);
      setAllowLeave(true);
      hideDrawer();
    }
    const order = entries.filter((entry) => entry !== referencePhoto).map((entry) => entry.key);
    focusAfterRemove.current = { key: focusAfterRemoval(order, keys) };
  }
  useEffect(() => {
    // Waits for the drawer that held the removed image to close, since a sheet's focus
    // trap would take the focus back.
    const pending = focusAfterRemove.current;
    if (!pending || selected) return;
    focusAfterRemove.current = null;
    const tile = pending.key ? document.getElementById(tileOpenId(pending.key)) : null;
    (tile ?? gallerySection.current)?.focus();
  });

  /** Takes images out of the counts at once. They stay on screen, gray, until Restore. */
  function removeImages(removed: GalleryEntry[]) {
    const ids = removed.flatMap((entry) => (entry.item && !hiddenIds.has(entry.item.id) ? [entry.item.id] : []));
    if (ids.length === 0) return;
    const batch = nextRemoval.current++;
    pendingRemovals.current.set(batch, ids);
    setHiddenIds((current) => new Set([...current, ...ids]));
    const keys = new Set(removed.map((entry) => entry.key));
    setTicked((current) => new Set([...current].filter((key) => !keys.has(key))));
    handOffFocus(removed);
    showToast(tCount("dataset.removed", ids.length), {
      action: { label: t("dataset.undo"), onAction: () => undoRemoval(batch), undo: true },
    });
  }

  /** Puts set-aside images back. An empty batch is dropped, so Continue will not delete them. */
  function restoreImages(ids: readonly string[]) {
    if (ids.length === 0) return;
    const dropping = new Set(ids);
    setHiddenIds((current) => new Set([...current].filter((id) => !dropping.has(id))));
    for (const [batch, batchIds] of pendingRemovals.current) {
      const left = batchIds.filter((id) => !dropping.has(id));
      if (left.length === 0) pendingRemovals.current.delete(batch);
      else if (left.length !== batchIds.length) pendingRemovals.current.set(batch, left);
    }
  }

  /**
   * Sends every slot removal still open to Undo, latest slot first: ids are positional, so
   * deleting a later slot leaves the earlier ids as they were. Their toasts close, since
   * there is nothing left to undo. The renumbered plan and the end of the hiding land in
   * one update, so a hidden id never hides the slot that took its number. Answers how an
   * id from before maps to the same slot's id now.
   */
  async function commitSlotRemovals(): Promise<(slotId: string) => string> {
    const unchanged = (slotId: string) => slotId;
    const batches = [...pendingSlotRemovals.current.values()];
    if (batches.length === 0) return unchanged;
    pendingSlotRemovals.current.clear();
    for (const { dismiss } of batches) dismiss();
    const removed = new Set(batches.flatMap(({ slotIds: ids }) => ids));
    const kept = (plan?.slots ?? []).filter((slot) => !removed.has(slot.slotId)).map((slot) => slot.slotId);
    let next: Plan | null = null;
    try {
      for (const slotId of [...removed].sort().reverse()) {
        next = composed ? await removePlanSlot(workflow.id, slotId) : await setPlanSlotSkipped(workflow.id, slotId, true);
      }
    } finally {
      if (next) setPlan(next);
      setHiddenSlotIds(new Set());
    }
    // A composed plan closes up in the same order; a skipped slot keeps its id.
    const renumbered = composed && next ? new Map(kept.map((slotId, index) => [slotId, next.slots[index]?.slotId ?? slotId])) : null;
    return (slotId) => renumbered?.get(slotId) ?? slotId;
  }

  function undoSlotRemoval(batch: number) {
    const pending = pendingSlotRemovals.current.get(batch);
    if (!pending) return;
    pendingSlotRemovals.current.delete(batch);
    setHiddenSlotIds((current) => new Set([...current].filter((id) => !pending.slotIds.includes(id))));
  }

  /** Takes a planned image out of the plan at once, with the same Undo as a generated one. */
  function removeSlot(entry: GalleryEntry) {
    if (!entry.slot) return;
    const slotIds = [entry.slot.slotId];
    const batch = nextRemoval.current++;
    setHiddenSlotIds((current) => new Set([...current, ...slotIds]));
    handOffFocus([entry]);
    const dismiss = showToast(tCount("dataset.removed", 1), {
      action: { label: t("dataset.undo"), onAction: () => undoSlotRemoval(batch), undo: true },
      onClose: () =>
        void commitSlotRemovals().catch((cause: unknown) => setError({ cause, fallback: "dataset.save_error", place: "bar" })),
    });
    pendingSlotRemovals.current.set(batch, { slotIds, dismiss });
  }

  // Leaving the stage ends every Undo window: what was removed is deleted then.
  useEffect(() => {
    const pending = pendingRemovals.current;
    const pendingSlots = pendingSlotRemovals.current;
    return () => {
      for (const ids of pending.values()) for (const id of ids) void deleteItem(id).catch(() => undefined);
      pending.clear();
      const slotIds = [...pendingSlots.values()].flatMap(({ slotIds: ids }) => ids).sort().reverse();
      pendingSlots.clear();
      void slotIds
        .reduce(
          (previous, slotId) =>
            previous.then(() =>
              composed ? removePlanSlot(workflow.id, slotId) : setPlanSlotSkipped(workflow.id, slotId, true),
            ),
          Promise.resolve<unknown>(null),
        )
        .catch(() => undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once, on leaving the stage
  }, []);

  function regenerateImages(chosen: GalleryEntry[]) {
    for (const entry of chosen) {
      const item = entry.item;
      if (!item || hiddenIds.has(item.id)) continue;
      void withTile(
        entry.key,
        item.status === "failed" ? "dataset.retry_image_error" : "dataset.regenerate_image_error",
        async () => {
          await regenerateItem(item.id, { instruction: instructionFor(entry) || undefined });
          setResubmitted((current) => new Map(current).set(entry.key, { itemId: item.id, versionId: item.currentVersionId }));
          reload();
          reloadJobs();
        },
        { saves: false },
      );
    }
  }

  function toggleTicked(key: string) {
    setTicked((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  // A composed slot is dropped; an axis plan's combination is skipped instead.
  function removeEntry(entry: GalleryEntry) {
    if (entry.item) removeImages([entry]);
    else removeSlot(entry);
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

  // Continue is the header's only action, in every phase. Until there is a set training
  // accepts it is turned off, and the reason sits beside it.
  const continueBlocker = !hasItems
    ? t("dataset.continue_needs_images")
    : generating
      ? t("dataset.generating", loaded ? progress : { done: byStatus.generated ?? 0, total: workflow.itemSummary.total })
      : status === "ready" || status === "error"
        ? reviewBlocker({ loadFailed: status === "error", counts, stopped: stoppedCount })
        : null;
  const tickedEntries = entries.filter((entry) => entry.item && ticked.has(entry.key));
  const primary = (
    <>
      {phase === "review" && tickedEntries.length > 0 ? (
        <SelectionActions
          count={tickedEntries.length}
          disabled={busy !== null || counts.generating > 0}
          onRegenerate={() => {
            regenerateImages(tickedEntries);
            setTicked(new Set());
          }}
          onRemove={() => removeImages(tickedEntries)}
          onClear={() => setTicked(new Set())}
        />
      ) : null}
      {continueBlocker ? (
        <span
          id={CONTINUE_BLOCKER_ID}
          className="self-center text-caption text-muted-foreground max-lg:basis-full max-lg:text-center"
        >
          {continueBlocker}
        </span>
      ) : null}
      <Button
        variant="primary"
        busy={busy === "continuing"}
        disabled={busy !== "continuing" && (continueBlocker !== null || busy !== null || !loaded || captioning)}
        aria-describedby={continueBlocker ? CONTINUE_BLOCKER_ID : undefined}
        onClick={() => void continueToTraining()}
      >
        {t("dataset.continue")}
      </Button>
    </>
  );

  // Generate dataset and its reasons, for the bar above the gallery before any image exists.
  const promptsWritten = Boolean(plan) && !needsInstructions(plan!);
  const tooManyAxes = !composed && productImageCount(axesDraft) > MAX_DATASET_SIZE;
  // Before the prompts are written every planned image counts; after, only what will render.
  const toGenerate = promptsWritten ? imagesToGenerate(plannedSlots) : imageCount;
  const generateReason = noReferences
    ? t("dataset.no_references")
    : tooManyAxes
      ? t("dataset.too_many", { maximum: MAX_DATASET_SIZE })
      : !planPending && toGenerate < MIN_TRAINING_IMAGES
        ? t("dataset.too_few", { minimum: MIN_TRAINING_IMAGES })
        : phase === "instructions" && plan && needsInstructions(plan)
          ? t("dataset.prompts_missing")
          : null;
  const generateConnect = !promptsWritten && !connections.planner ? connections.plannerProvider : !connections.runpod ? "runpod" : null;
  const generateActions = hasItems ? (
    <div>
      <Button onClick={() => setPhaseParam("review")}>{t("dataset.review_images")}</Button>
    </div>
  ) : (
    <GenerateActions
      connect={generateConnect}
      reason={generateReason}
      disabled={busy !== null || composition.saving || planPending}
      generating={busy === "starting" || (busy === "writing" && writingFor === "generate")}
      onGenerate={() => void generateDataset()}
    />
  );

  // Counts show only for a problem: a set that holds fewer images than were planned.
  const plannedImages = plan ? plannedCount(plannedSlots) : 0;
  const keptImages = entries.filter((entry) => entry.slot && entry.item && !hiddenIds.has(entry.item.id)).length;
  const shortfall =
    phase === "review" && !uploaded && plan && keptImages < plannedImages
      ? { count: keptImages, planned: plannedImages, belowMinimum: counts.generated < MIN_TRAINING_IMAGES }
      : null;
  const bandCounts = (band: "close" | "bust" | "body") => plannedSlots.filter((slot) => slot.band === band && !slot.skipped).length;

  const bar =
    phase === "compose" ? (
      <CompositionPhase
        mix={composed && plan ? { close: bandCounts("close"), bust: bandCounts("bust"), body: bandCounts("body") } : null}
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
        count={renderable}
        withPhoto={addsReferencePhoto(plannedSlots)}
        writtenFor={
          composed ? [t("dataset.clothing_summary", { choice: t(CLOTHING_LABEL_KEY[workflow.clothingMode]) })] : []
        }
        editedCount={editedCount}
        disabled={busy !== null || !connections.planner}
        onChangeComposition={hasItems ? undefined : () => setPhaseParam("compose", { history: "push" })}
        onRewrite={() => setGuidanceOpen(true)}
        rewriteRef={rewriteButton}
      />
    ) : phase === "generating" ? (
      <div className="grid gap-3">
        <GenerationPhase progress={progress} bands={bandProgress(entries)} rampUp={rampUp} />
        <div>
          <Button
            busy={busy === "stopping"}
            reserveSpinner
            disabled={busy !== "stopping" && runningGeneration(jobs).length === 0}
            onClick={() => void stop()}
          >
            {t("dataset.stop_generating")}
          </Button>
        </div>
      </div>
    ) : (
      <>
      {counts.missingCaption > 0 && !connections.planner ? (
        <div>
          <ConnectAction service={connections.plannerProvider} />
        </div>
      ) : null}
      <ReviewPhase
        yourPhoto={
          referencePhoto?.item?.url
            ? { url: referencePhoto.item.thumbnailUrl ?? referencePhoto.item.url, onOpen: () => void selectTile(referencePhoto.key) }
            : null
        }
        rampUp={rampUp}
        failedCount={counts.failed}
        stoppedCount={stoppedCount}
        likenessShown={entries.some((entry) => {
          const check = likenessCheck(entry.item);
          return check !== null && check.status !== "unavailable";
        })}
        missingCaptions={counts.missingCaption}
        captionProgress={captioning ? { done: counts.captioned, total: counts.generated } : null}
        disabled={busy !== null || counts.generating > 0}
        retrying={busy === "retrying"}
        onRetryFailed={() => void retryFailed()}
        onWriteCaptions={() => void writeCaptions()}
        shortfall={shortfall}
      />
      </>
    );

  const drawer = drawerEntry ? (
    <ImageDrawer
      key={`${drawerEntry.key}:${selected ? shownDrawer.opening : leavingDrawer?.opening}`}
      open={Boolean(selected)}
      entry={drawerEntry}
      phase={phase}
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
      removed={Boolean(drawerEntry.item && hiddenIds.has(drawerEntry.item.id))}
      onRemove={() => {
        const id = drawerEntry.item?.id;
        if (id && hiddenIds.has(id)) restoreImages([id]);
        else removeEntry(drawerEntry);
      }}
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
        entries={entries.filter((entry) => entry !== referencePhoto)}
        phase={phase}
        composed={composed && isComposedPlan(plan)}
        // A caption run marks no tile: its progress is the bar's line, and the images
        // stay readable while it runs.
        busyKeys={busy === "writing" ? new Set(entries.map((entry) => entry.key)) : new Set([...busyKeys, ...resubmitted.keys()])}
        selectedKey={selected?.key ?? null}
        onSelect={(key) => void selectTile(key)}
        review={
          phase === "review"
            ? {
                selected: ticked,
                onToggle: toggleTicked,
                onRegenerate: (entry) => regenerateImages([entry]),
                onRemove: (entry) => removeImages([entry]),
                removed: hiddenIds,
                onRestore: (entry) => {
                  if (entry.item) restoreImages([entry.item.id]);
                },
                disabled: busy !== null,
              }
            : undefined
        }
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
        className={cn("mb-0", STICKY_STAGE_HEADER)}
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
            <section
              ref={gallerySection}
              tabIndex={-1}
              // While the drawer floats over the card's right side, the bar and the gallery
              // keep clear of it: the tiles reflow into fewer columns rather than sit,
              // still focusable, under the panel.
              className={cn(
                "grid grid-cols-[minmax(0,1fr)] gap-3 outline-none",
                drawer && "lg:pr-[calc(var(--drawer-width)+var(--spacing-3))]",
              )}
              aria-busy={busy !== null || undefined}
            >
              {showBar ? (
                <Inset className="grid gap-3 py-(--box-padding)">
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
                        onSave={(text) =>
                          void run(null, "dataset.save_error", async () => applyPlan(await updatePlannerPrompt(workflow.id, text)), {
                            place: "bar",
                            saves: true,
                          })
                        }
                      />
                    </Disclosure>
                  ) : null}
                  {phase === "compose" || phase === "instructions" ? generateActions : null}
                  {errorAt("bar")}
                </Inset>
              ) : null}
              {body}
            </section>
          </Card>
        </SplitWithDrawer>
      )}
      {guidanceOpen ? (
        <WriteGuidanceDialog
          workflowId={workflow.id}
          editedCount={editedCount}
          onClose={() => setGuidanceOpen(false)}
          onWrite={({ guidance, replaceEdited }) => {
            setGuidanceOpen(false);
            void write("rewrite", !replaceEdited, guidance);
          }}
          returnFocusTo={() => rewriteButton.current}
        />
      ) : null}
    </div>
  );
}
