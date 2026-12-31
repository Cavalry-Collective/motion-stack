import { useEffect, useId, useRef, useState } from "react";
import type { RefObject } from "react";
import { Plus } from "lucide-react";

import { Badge } from "@/components/atoms/Badge";
import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { ErrorText } from "@/components/atoms/ErrorText";
import { Input } from "@/components/atoms/Input";
import { Label } from "@/components/atoms/Label";
import { ProgressBar } from "@/components/atoms/ProgressBar";
import { ActionError } from "@/components/molecules/ActionError";
import { useConfirm } from "@/components/molecules/ConfirmDialog";
import { Dropzone } from "@/components/molecules/Dropzone";
import { ErrorState } from "@/components/molecules/ErrorState";
import { Field } from "@/components/molecules/Field";
import { OptionCard, OptionGrid } from "@/components/molecules/OptionCard";
import { SectionHead } from "@/components/molecules/SectionHead";
import { SegmentedControl } from "@/components/molecules/SegmentedControl";
import { SkeletonTiles } from "@/components/molecules/SkeletonGroup";
import { Tile, TileGrid, tileTone } from "@/components/molecules/Tile";
import { PageHeader } from "@/components/templates/Page";
import { SplitWithDrawer } from "@/components/templates/SplitWithDrawer";
import { DESKTOP_QUERY, useMediaQuery } from "@/lib/use-media-query";
import { t, tCount } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { cn } from "@/lib/cn";
import { errorCorrelationId, errorMessage } from "@/lib/error-message";
import { useNavigationState, usePathname, useRouter } from "@/lib/navigation";
import { routes } from "@/lib/routes";
import { workflowFamilyLabel, workflowTypeLabel } from "@/lib/workflow-labels";
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_MEGABYTES, deleteItem, runCaptions, uploadItems } from "@/services/dataset";
import {
  DATASET_SIZES,
  MAX_REFERENCES,
  REFERENCE_CONTENT_TYPES,
  WORKFLOW_FAMILIES,
  WORKFLOW_TYPES,
  addReference,
  createWorkflow,
  removeReference,
  updateWorkflow,
} from "@/services/workflows";
import type {
  DatasetSize,
  Reference,
  SourceMode,
  UpdateWorkflowInput,
  Workflow,
  WorkflowDetail,
  WorkflowFamily,
  WorkflowType,
} from "@/services/workflows";

import type { SaveState } from "../wizard/WizardShell";
import { useDatasetItems } from "../wizard/use-dataset-items";
import { useUrlState } from "../wizard/use-url-state";
import { ReferenceDrawer } from "./ReferenceDrawer";
import { STICKY_STAGE_HEADER, StageMainAction } from "./StageMainAction";
import type { StudioHandoff } from "./StudioShell";
import {
  MAX_UPLOADED_IMAGES,
  UPLOAD_CONTENT_TYPES,
  continueBlocker,
  isTriggerFollowing,
  isTriggerWordValid,
  nextStepFor,
  screenImageFiles,
  subjectLocks,
  triggerFor,
} from "./subject-model";
import type { ContinueBlocker } from "./subject-model";
import { useImageUploads } from "./use-image-uploads";

const TYPE_CAPTION_KEY: Record<WorkflowType, MessageKey> = {
  character: "type.character_caption",
  clothing: "type.clothing_caption",
  expression: "type.expression_caption",
  pose: "type.pose_caption",
  camera_angle: "type.camera_angle_caption",
  object: "type.object_caption",
  location: "type.location_caption",
};

const EFFORT_LABEL_KEY: Record<DatasetSize, MessageKey> = {
  low: "composition.size_low",
  standard: "composition.size_standard",
  max: "composition.size_max",
};

const EFFORT_HELP_KEY: Record<DatasetSize, MessageKey> = {
  low: "subject.effort_help_low",
  standard: "subject.effort_help_standard",
  max: "subject.effort_help_max",
};

/** What a LoRA plans at until the creator picks (env.js DEFAULT_DATASET_SIZE in production). */
const DEFAULT_EFFORT: DatasetSize = "standard";

/** One plain line per effort: what it costs and what it gives, no counts. */
function EffortHelp() {
  return (
    <span className="grid gap-1">
      {DATASET_SIZES.map((candidate) => (
        <span key={candidate}>{t(EFFORT_HELP_KEY[candidate])}</span>
      ))}
    </span>
  );
}

const REFERENCE_TYPES = REFERENCE_CONTENT_TYPES.join(",");
const UPLOAD_TYPES = UPLOAD_CONTENT_TYPES.join(",");

/** Field names double as focus keys across the new-LoRA hand-off. */
const NAME_FIELD = "lora-name";
const TRIGGER_FIELD = "lora-trigger";

export type SubjectStageProps = {
  /** Null on the new-LoRA screen, before the first save creates it. */
  workflow: WorkflowDetail | null;
  refresh: () => Promise<void>;
  applyWorkflow: (updated: Workflow) => void;
  setSaveState: (state: SaveState) => void;
};

/**
 * Where a failure is shown: next to the control that caused it, so the message is not
 * a banner at the foot of the page. `name` sits under the name and trigger fields,
 * `details` at the end of the first card, `images` under the photos, `continue` under
 * the primary action.
 */
type ErrorPlace = "name" | "details" | "images" | "continue";

type StageError = {
  cause: unknown;
  fallback: MessageKey;
  place: ErrorPlace;
  /** The action Try again re-runs; the stage maps it to its current handler. */
  retry?: "create" | "continue";
};

/**
 * The Subject stage:
 * everything the dataset is built from, on one screen with one primary action. Each
 * field saves as it changes. On the new-LoRA screen the first save — leaving the name
 * field with a name in it, or adding a photo — creates the LoRA and moves the address
 * to it.
 */
// Character is the type the planner, captions and training have been tuned and tested on;
// the others work but have had far less use, so the picker says so.
const PROVEN_TYPES: ReadonlySet<WorkflowType> = new Set(["character"]);

export function SubjectStage({ workflow, refresh, applyWorkflow, setSaveState }: SubjectStageProps) {
  const router = useRouter();
  const handoff = useNavigationState<StudioHandoff>();
  // The create runs on the name's blur, which also fires when the creator leaves the
  // screen by a link. The LoRA is still made, but the address only moves to it if the
  // creator is still here.
  const pathname = usePathname();
  const currentPath = useRef(pathname);
  const mounted = useRef(true);
  useEffect(() => {
    currentPath.current = pathname;
  });
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const rootRef = useRef<HTMLDivElement>(null);
  const imagesRef = useRef<HTMLDivElement>(null);
  // Set when the creator presses Browse files straight from the name field. The name's
  // blur would otherwise create the LoRA and move the address while the file picker is
  // open, and the chosen files would land on a screen that is gone; the pick creates it.
  const pickingFile = useRef(false);
  const ids = useId();
  const blockerId = `${ids}-blocker`;

  const [name, setName] = useState(workflow?.name ?? "");
  const [nameFrom, setNameFrom] = useState(workflow?.name ?? "");
  // A photo upload re-reads the LoRA and can hand back the name from before this edit.
  // Keep what the creator has typed. Take a rename only when the field still shows the
  // previous saved name (the header, or another tab).
  if (workflow && workflow.name !== nameFrom) {
    const typed = name;
    const saved = nameFrom;
    setNameFrom(workflow.name);
    if (typed === saved) setName(workflow.name);
  }
  const [typedTrigger, setTypedTrigger] = useState(workflow?.triggerWord ?? "");
  const [triggerTouched, setTriggerTouched] = useState(
    workflow ? !isTriggerFollowing(workflow.name, workflow.triggerWord) : false,
  );
  const [triggerInvalid, setTriggerInvalid] = useState(false);
  const [type, setType] = useState<WorkflowType>(workflow?.type ?? "character");
  const [family, setFamily] = useState<WorkflowFamily>(workflow?.family ?? "sdxl");
  // A LoRA from before the choice has none saved and plans at the app default, Standard.
  const [effort, setEffort] = useState<DatasetSize>(workflow?.effort ?? DEFAULT_EFFORT);
  const [sourceMode, setSourceMode] = useState<SourceMode>(workflow?.sourceMode ?? "dataset_expand");
  const [creating, setCreating] = useState(false);
  const [continuing, setContinuing] = useState(false);
  // Set by the photo components while a batch is out. Continue pressed meanwhile waits
  // for it instead of reporting the photos it is still sending as missing.
  const [uploading, setUploading] = useState(false);
  const [waitingForUpload, setWaitingForUpload] = useState(false);
  const [error, setError] = useState<StageError | null>(null);
  const [announcement, setAnnouncement] = useState("");
  // The field Continue was pressed without, so the gap is named there until it is
  // filled. The next gap is only named on the next press.
  const [blockerShownAt, setBlockerShownAt] = useState<ContinueBlocker["field"] | null>(null);

  const trigger = triggerFor(name.trim(), typedTrigger, triggerTouched);
  // Only a one-token trigger word is ever sent; the field says why another is not.
  const savableTrigger = isTriggerWordValid(trigger.trim()) ? trigger.trim() : "";
  const locks = workflow
    ? subjectLocks(workflow)
    : { type: false, family: false, source: false, images: false, effort: false };
  const [referenceParam, setReferenceParam] = useUrlState("reference");
  const referenceParamRef = useRef(referenceParam);
  useEffect(() => {
    referenceParamRef.current = referenceParam;
  });
  // Registered by the photo grid, which owns the confirm and the removal.
  const removeReferenceByIdRef = useRef<(referenceId: string) => Promise<boolean>>(async () => false);
  const asSheet = !useMediaQuery(DESKTOP_QUERY);
  const openReference =
    !locks.images && sourceMode === "dataset_expand"
      ? (workflow?.references.find((reference) => reference.id === referenceParam) ?? null)
      : null;

  // What the screen shows right now, for the edits made while a create is in flight.
  const latest = useRef({ name, trigger: savableTrigger, type, family, effort, sourceMode });
  useEffect(() => {
    latest.current = { name, trigger: savableTrigger, type, family, effort, sourceMode };
  });

  const focusKey = handoff?.focus ?? null;
  useEffect(() => {
    if (focusKey) rootRef.current?.querySelector<HTMLElement>(`[name="${focusKey}"]`)?.focus();
  }, [focusKey]);

  async function save(patch: UpdateWorkflowInput, place: ErrorPlace, fallback: MessageKey = "start.save_error"): Promise<boolean> {
    if (!workflow) return true;
    setSaveState("saving");
    setError(null);
    try {
      applyWorkflow(await updateWorkflow(workflow.id, patch));
      setSaveState("saved");
      return true;
    } catch (cause) {
      // The message sits beside the control, so the header does not repeat it.
      setSaveState("idle");
      setError({ cause, fallback, place });
      return false;
    }
  }

  /**
   * Creates the LoRA, saves what changed while the create was out, runs `beforeMove`
   * (the photos that prompted the create) and moves the address to the new LoRA.
   */
  async function create(trimmedName: string, beforeMove?: (workflowId: string) => Promise<Reference[]>) {
    const startedOn = currentPath.current;
    setCreating(true);
    setSaveState("saving");
    setError(null);
    const sent = { name: trimmedName, trigger: savableTrigger, type, family, effort };
    let created: Workflow;
    try {
      created = await createWorkflow({
        name: sent.name,
        type: sent.type,
        family: sent.family,
        effort: sent.effort,
        trigger_word: sent.trigger || null,
        description: null,
      });
    } catch (cause) {
      setCreating(false);
      setSaveState("idle");
      setError({ cause, fallback: "subject.create_error", place: "name", retry: "create" });
      return;
    }

    // Anything changed while the create was out is saved before the address moves,
    // because the screen at the new address starts from what the server holds.
    const now = latest.current;
    const patch: UpdateWorkflowInput = { source_mode: now.sourceMode };
    if (now.type !== sent.type) patch.type = now.type;
    if (now.family !== sent.family) patch.family = now.family;
    if (now.effort !== sent.effort) patch.effort = now.effort;
    if (now.name.trim() && now.name.trim() !== sent.name) patch.name = now.name.trim();
    if (now.trigger && now.trigger !== sent.trigger) patch.trigger_word = now.trigger;
    let saved = created;
    try {
      saved = await updateWorkflow(created.id, patch);
      setSaveState("saved");
    } catch {
      // The LoRA exists either way; the indicator says the last edit did not land.
      setSaveState("error");
    }
    const references = beforeMove ? await beforeMove(created.id) : [];
    if (!mounted.current || currentPath.current !== startedOn) return;

    const active = document.activeElement;
    const focus =
      active instanceof HTMLElement && rootRef.current?.contains(active) ? active.getAttribute("name") : null;
    const state: StudioHandoff = {
      workflow: {
        ...saved,
        references,
        plan: null,
        itemSummary: { total: 0, captioned: 0, byStatus: {} },
        trained: false,
        targets: [],
        testPromptsDefault: [],
        publishedOn: [],
      },
      focus,
    };
    router.replace(routes.studioStage(created.id, "subject"), { state });
  }

  function handleNameBlur() {
    const trimmed = name.trim();
    if (!workflow) {
      const picking = pickingFile.current;
      pickingFile.current = false;
      if (trimmed && !creating && !picking) void create(trimmed);
      return;
    }
    if (!trimmed) {
      setName(workflow.name);
      return;
    }
    if (trimmed === workflow.name) return;
    const patch: UpdateWorkflowInput = { name: trimmed };
    // A following trigger word moves with the name; one the creator typed stays.
    if (!triggerTouched && savableTrigger) patch.trigger_word = savableTrigger;
    void save(patch, "name");
  }

  function handleTriggerBlur() {
    const typed = typedTrigger.trim();
    // Clearing the field hands the trigger word back to the name.
    if (!typed) setTriggerTouched(false);
    if (typed && !isTriggerWordValid(typed)) {
      setTriggerInvalid(true);
      return;
    }
    setTriggerInvalid(false);
    const word = triggerFor(name.trim(), typed, typed.length > 0);
    if (workflow && word && word !== workflow.triggerWord) void save({ trigger_word: word }, "name");
  }

  async function choose<T>(next: T, current: T, apply: (value: T) => void, patch: UpdateWorkflowInput, place: ErrorPlace) {
    apply(next);
    if (!(await save(patch, place))) apply(current);
  }

  const referenceCount = workflow?.references.length ?? 0;
  const uploadedCount = workflow?.itemSummary.total ?? 0;
  // While photos are on their way, the count they will change is not yet known.
  const blocker = uploading
    ? null
    : continueBlocker({ name, trigger: trigger.trim(), sourceMode, referenceCount, uploadedCount });
  if (blockerShownAt && blocker?.field !== blockerShownAt && !uploading) setBlockerShownAt(null);
  const shownBlocker = blocker?.field === blockerShownAt ? blocker : null;
  const blockerAt = (field: ContinueBlocker["field"]) => (shownBlocker?.field === field ? shownBlocker.message : undefined);

  /** Takes the creator to what Continue is missing and names it there. */
  function showBlocker(missing: ContinueBlocker) {
    setBlockerShownAt(missing.field);
    const root = rootRef.current;
    const target =
      missing.field === "images"
        ? (root?.querySelector<HTMLElement>('input[type="file"]:not(:disabled)') ?? imagesRef.current)
        : root?.querySelector<HTMLElement>(`[name="${missing.field === "name" ? NAME_FIELD : TRIGGER_FIELD}"]`);
    target?.scrollIntoView?.({ block: "center" });
    target?.focus({ preventScroll: true });
  }

  async function handleContinue() {
    setSaveState("idle");
    if (uploading) {
      setWaitingForUpload(true);
      setAnnouncement(t("subject.waiting_upload"));
      return;
    }
    if (blocker) {
      showBlocker(blocker);
      return;
    }
    if (!workflow) return;
    const step = nextStepFor(sourceMode);
    const continuedBefore = locks.images;
    setContinuing(true);
    setError(null);
    if (sourceMode === "upload_dataset" && !continuedBefore) setAnnouncement(t("subject.captioning"));
    try {
      const patch: UpdateWorkflowInput = { current_step: step };
      if (savableTrigger && savableTrigger !== workflow.triggerWord) patch.trigger_word = savableTrigger;
      if (family !== workflow.family) patch.family = family;
      applyWorkflow(await updateWorkflow(workflow.id, patch));
      // Captions carry the trigger word, so they start only once it is saved.
      if (sourceMode === "upload_dataset" && !continuedBefore) {
        await runCaptions(workflow.id, { style: "natural_language", scope: "missing", overwrite_edited: false });
      }
      router.push(routes.studioStage(workflow.id, "dataset"), { viewTransition: true });
    } catch (cause) {
      setContinuing(false);
      setError({ cause, fallback: "subject.continue_error", place: "continue", retry: "continue" });
    }
  }

  // The handler from the latest render, which sees the refreshed LoRA.
  const continueNow = useRef(handleContinue);
  useEffect(() => {
    continueNow.current = handleContinue;
  });

  // The LoRA as it was when the batch went out. `refresh` only asks the shell to
  // reload, so the photos that landed show up in a later `workflow` than this one.
  const workflowBeforeUpload = useRef(workflow);
  function trackUpload(active: boolean) {
    if (active) workflowBeforeUpload.current = workflow;
    setUploading(active);
  }

  // Runs the Continue pressed during an upload once the batch has landed and the
  // reloaded LoRA has arrived, so the check sees the photos that were on their way. A
  // failed upload stops here: its message is already under the photos.
  useEffect(() => {
    if (!waitingForUpload || uploading) return;
    const failed = error?.place === "images";
    if (!failed && workflow === workflowBeforeUpload.current) return;
    setWaitingForUpload(false);
    if (!failed) void continueNow.current();
  }, [waitingForUpload, uploading, error?.place, workflow]);

  // A photo can come before the name; the LoRA is then created untitled, to rename.
  function createWithReferences(sendReferences: (workflowId: string) => Promise<Reference[]>) {
    return creating ? Promise.resolve() : create(name.trim() || t("subject.untitled"), sendReferences);
  }

  const retryActions = {
    create: () => void create(name.trim()),
    continue: () => void handleContinue(),
  };
  function errorAt(place: ErrorPlace, align: "start" | "end" = "start") {
    if (error?.place !== place) return null;
    return (
      <ActionError
        error={error.cause}
        fallbackKey={error.fallback}
        onRetry={error.retry ? retryActions[error.retry] : undefined}
        align={align}
      />
    );
  }

  const referenceDrawer = openReference ? (
    <ReferenceDrawer
      reference={openReference}
      asSheet={asSheet}
      onClose={() => setReferenceParam(null)}
      onReplaced={refresh}
      onRemove={() => {
        const id = openReference.id;
        void removeReferenceByIdRef.current(id).then((removed) => {
          if (removed) setReferenceParam(null);
        });
      }}
    />
  ) : null;

  return (
    <SplitWithDrawer drawer={referenceDrawer} overlay>
      <div ref={rootRef} className="grid gap-4">
        <PageHeader
          title={t("subject.title")}
          className={cn("mb-0", STICKY_STAGE_HEADER)}
          actions={
            <StageMainAction>
            <div className="grid justify-items-end gap-1 max-lg:justify-items-stretch">
              <div className="flex flex-wrap items-center justify-end gap-3 max-lg:*:flex-1">
                {blocker ? (
                  // Not shown here: pressing Continue names the gap at its field.
                  <span id={blockerId} className="sr-only">
                    {blocker.message}
                  </span>
                ) : null}
                <Button
                  variant="primary"
                  busy={continuing || waitingForUpload}
                  reserveSpinner
                  aria-describedby={blocker ? blockerId : undefined}
                  onClick={() => void handleContinue()}
                >
                  {/* The label stays put while busy; the spinner says it is working and the
                      status line below says what it is waiting for. */}
                  {t("subject.continue")}
                </Button>
              </div>
              {errorAt("continue", "end")}
              <span role="status" className="sr-only">
                {announcement}
              </span>
            </div>
            </StageMainAction>
          }
        />

        <Card className="grid gap-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("start.name_label")} error={blockerAt("name")}>
              <Input
                name={NAME_FIELD}
                // A LoRA's name, not the creator's: no person-name autofill.
                autoComplete="off"
                value={name}
                onChange={(event) => setName(event.target.value)}
                onBlur={handleNameBlur}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.currentTarget.blur();
                }}
              />
            </Field>
            <Field
              label={t("subject.trigger_label")}
              error={triggerInvalid ? t("subject.trigger_invalid") : blockerAt("trigger")}
            >
              <Input
                name={TRIGGER_FIELD}
                value={trigger}
                invalid={triggerInvalid}
                spellCheck={false}
                onChange={(event) => {
                  const next = event.target.value;
                  setTypedTrigger(next);
                  setTriggerTouched(true);
                  if (triggerInvalid && (!next.trim() || isTriggerWordValid(next.trim()))) setTriggerInvalid(false);
                }}
                onBlur={handleTriggerBlur}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.currentTarget.blur();
                }}
              />
            </Field>
          </div>
          {errorAt("name")}

          <fieldset className="m-0 grid gap-2 border-0 p-0">
            {/* asChild keeps the fieldset's real <legend>; Label supplies the shared label type.
                mb-2: a legend is not a grid item, so the fieldset's gap does not reach it. */}
            <Label asChild className="mb-2 p-0">
              <legend>{t("subject.type_label")}</legend>
            </Label>
            <OptionGrid className="grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))]">
              {WORKFLOW_TYPES.map((candidate) => (
                <OptionCard
                  key={candidate}
                  name="lora-type"
                  title={workflowTypeLabel(candidate)}
                  captions={[t(TYPE_CAPTION_KEY[candidate])]}
                  badge={PROVEN_TYPES.has(candidate) ? undefined : t("subject.type_experimental")}
                  checked={type === candidate}
                  disabled={locks.type}
                  onChange={() => void choose(candidate, type, setType, { type: candidate }, "details")}
                />
              ))}
            </OptionGrid>
          </fieldset>

          <div className="grid justify-items-start gap-2">
            <Label asChild>
              <span>{t("subject.family_label")}</span>
            </Label>
            <SegmentedControl
              label={t("subject.family_label")}
              options={WORKFLOW_FAMILIES.map((candidate) => ({
                value: candidate,
                label: workflowFamilyLabel(candidate),
              }))}
              value={family}
              disabled={locks.family}
              onValueChange={(next) => void choose(next, family, setFamily, { family: next }, "details")}
            />
          </div>

          <Field label={t("subject.effort_label")} help={<EffortHelp />}>
            {(control) => (
              // Sized to its buttons like the model family above, not stretched across the card.
              <div className="flex">
              <SegmentedControl
                label={t("subject.effort_label")}
                aria-describedby={control["aria-describedby"]}
                options={DATASET_SIZES.map((candidate) => ({ value: candidate, label: t(EFFORT_LABEL_KEY[candidate]) }))}
                value={effort}
                disabled={locks.effort}
                onValueChange={(next) => void choose(next, effort, setEffort, { effort: next }, "details")}
              />
              </div>
            )}
          </Field>
          {errorAt("details")}
        </Card>

        <Card asChild className="grid gap-3">
          <section
            ref={imagesRef}
            onPointerDownCapture={(event) => {
              const target = event.target;
              if (
                !workflow &&
                target instanceof HTMLInputElement &&
                target.type === "file" &&
                document.activeElement?.getAttribute("name") === NAME_FIELD
              ) {
                pickingFile.current = true;
              }
            }}
          >
            {/* gap-2: the lock note sits as close under its heading as the other notes do under their labels. */}
            <div className="grid gap-2">
              <SectionHead
                as="h2"
                title={sourceMode === "upload_dataset" ? t("subject.dataset_title") : t("subject.references_title")}
                trail={
                  <SegmentedControl
                    size="sm"
                    label={t("subject.source_label")}
                    options={[
                      { value: "dataset_expand", label: t("subject.source_references") },
                      { value: "upload_dataset", label: t("subject.source_upload") },
                    ]}
                    value={sourceMode}
                    disabled={locks.source}
                    onValueChange={(next) =>
                      void choose<SourceMode>(next, sourceMode, setSourceMode, { source_mode: next }, "images")
                    }
                  />
                }
              />
            </div>
            {sourceMode === "upload_dataset" ? (
              workflow ? (
                <UploadedImages
                  workflowId={workflow.id}
                  count={uploadedCount}
                  locked={locks.images}
                  refresh={refresh}
                  setSaveState={setSaveState}
                  setError={setError}
                  setUploading={trackUpload}
                />
              ) : (
                <UploadDrop
                  disabled
                  nameFirst={name.trim().length === 0}
                  busy={false}
                  count={0}
                  uploads={null}
                  onFiles={() => undefined}
                />
              )
            ) : (
              <ReferencePhotos
                workflow={workflow}
                locked={locks.images}
                refresh={refresh}
                setSaveState={setSaveState}
                setError={setError}
                setUploading={trackUpload}
                creating={creating}
                createWithReferences={createWithReferences}
                onOpen={(referenceId) => setReferenceParam(referenceId, { history: asSheet ? "push" : "replace" })}
                removeReferenceByIdRef={removeReferenceByIdRef}
                onRemoved={(referenceId) => {
                  if (referenceParamRef.current === referenceId) setReferenceParam(null);
                }}
              />
            )}
            {blockerAt("images") ? <ErrorText>{blockerAt("images")}</ErrorText> : null}
            {errorAt("images")}
          </section>
        </Card>
      </div>
    </SplitWithDrawer>
  );
}

/** Leads a greyed-out drop area's hint with what unlocks it. */
function withNameFirst(nameFirst: boolean, hint: string): string {
  return nameFirst ? `${t("subject.name_first")} · ${hint}` : hint;
}

type ImagesProps = {
  locked: boolean;
  refresh: () => Promise<void>;
  setSaveState: (state: SaveState) => void;
  setError: (error: StageError | null) => void;
  setUploading: (uploading: boolean) => void;
};

/** Up to five reference photos; no slot is offered past the fifth. */
function ReferencePhotos({
  workflow,
  locked,
  refresh,
  setSaveState,
  setError,
  setUploading,
  creating,
  createWithReferences,
  onOpen,
  removeReferenceByIdRef,
  onRemoved,
}: ImagesProps & {
  workflow: WorkflowDetail | null;
  creating: boolean;
  createWithReferences: (sendReferences: (workflowId: string) => Promise<Reference[]>) => Promise<void>;
  onOpen: (referenceId: string) => void;
  removeReferenceByIdRef: RefObject<(referenceId: string) => Promise<boolean>>;
  /** Clears the open photo once that photo is actually gone. */
  onRemoved: (referenceId: string) => void;
}) {
  const { confirm } = useConfirm();
  // On the new-LoRA screen the LoRA is created by the drop itself, so the target id is
  // only known once the batch starts.
  const target = useRef({ workflowId: workflow?.id ?? "", added: [] as Reference[] });
  // A photo the upload answered for but the reloaded LoRA does not list yet. Its pending
  // tile goes the moment its own request returns, while `refresh` only lands after the
  // whole batch, so without this the tile blinks out in between.
  const [landed, setLanded] = useState<Reference[]>([]);
  const uploads = useImageUploads(async (file) => {
    const reference = await addReference(target.current.workflowId, file);
    target.current.added.push(reference);
    setLanded((previous) => [...previous, reference]);
    // Re-read as each photo lands, so the stage rail counts it before the batch ends.
    if (workflow) void refresh();
  });
  const [refusals, setRefusals] = useState<string[]>([]);
  // The names of a batch picked before its upload starts. A photo picked on the new-LoRA
  // screen waits for the create first, and its tile shows from the pick, not from then.
  const [queued, setQueued] = useState<string[]>([]);
  const pendingNames = uploads.uploading ? uploads.pending : queued;
  const inFlight = pendingNames.length > 0;
  const listed = workflow?.references ?? [];
  const listedIds = new Set(listed.map((reference) => reference.id));
  const references = [
    ...listed,
    ...landed.filter((reference) => !listedIds.has(reference.id) && (!workflow || reference.workflowId === workflow.id)),
  ].sort((a, b) => a.position - b.position);
  const slotsLeft = MAX_REFERENCES - references.length;
  const tilesRef = useRef<HTMLDivElement>(null);
  const focusAfterRemoval = useFocusAfterRemoval(tilesRef, references.map((reference) => reference.id));

  async function send(workflowId: string, files: File[]): Promise<Reference[]> {
    target.current = { workflowId, added: [] };
    setSaveState("saving");
    // Handed to the upload in the same update, so the pending tiles never blink out.
    setQueued([]);
    try {
      await uploads.upload(files);
      setSaveState("saved");
    } catch (cause) {
      setSaveState("idle");
      setError({ cause, fallback: "references.upload_error", place: "images" });
    }
    return target.current.added;
  }

  async function handleFiles(fileList: FileList) {
    if (slotsLeft <= 0) return;
    const { accepted, refusals: refused } = await screenImageFiles(Array.from(fileList), {
      types: REFERENCE_CONTENT_TYPES,
      label: t("references.accepted_types"),
    });
    setRefusals(refused);
    setError(null);
    const batch = accepted.slice(0, slotsLeft);
    if (batch.length === 0) return;
    setQueued(batch.map((file) => file.name));
    setUploading(true);
    try {
      if (!workflow) {
        await createWithReferences((workflowId) => send(workflowId, batch));
        return;
      }
      await send(workflow.id, batch);
      await refresh();
    } finally {
      setQueued([]);
      setUploading(false);
    }
  }

  async function handleRemove(referenceId: string, index: number): Promise<boolean> {
    const confirmed = await confirm({
      title: t("references.remove_confirm"),
      body: t("references.remove_confirm_body"),
      confirmLabel: t("references.remove"),
    });
    if (!confirmed) return false;
    setSaveState("saving");
    setError(null);
    focusAfterRemoval(referenceId, index);
    try {
      await removeReference(referenceId);
      setLanded((previous) => previous.filter((reference) => reference.id !== referenceId));
      onRemoved(referenceId);
      setSaveState("saved");
      await refresh();
      return true;
    } catch (cause) {
      focusAfterRemoval(null, index);
      setSaveState("idle");
      setError({ cause, fallback: "references.remove_error", place: "images" });
      return false;
    }
  }

  useEffect(() => {
    removeReferenceByIdRef.current = (referenceId) => {
      const index = references.findIndex((reference) => reference.id === referenceId);
      return handleRemove(referenceId, index < 0 ? 0 : index);
    };
  });

  return (
    <div ref={tilesRef} className="contents">
      {references.length > 0 || inFlight ? (
        <TileGrid size="sm">
          {references.map((reference, index) => (
            <Tile
              key={reference.id}
              ratio="portrait"
              fit="contain"
              // The grid-sized derivative, or the stored upload for a reference added
              // before thumbnails existed (services/workflows.ts `referenceSchema`).
              imageUrl={reference.thumbnailUrl ?? reference.url}
              imageAlt={t("references.thumb_alt", { position: reference.position })}
              onSelect={locked ? undefined : () => onOpen(reference.id)}
              selectLabel={t("references.edit_photo", { position: reference.position })}
              tone={tileTone(index)}
              // A photo uploaded on this visit replaced its pending tile, so it settles in.
              arrived={landed.some((uploaded) => uploaded.id === reference.id)}
              below={
                locked ? null : (
                  <span className="flex">
                    <Button size="sm" variant="danger" data-remove-tile onClick={() => void handleRemove(reference.id, index)}>
                      {t("references.remove")}
                    </Button>
                  </span>
                )
              }
            />
          ))}
          {pendingNames.map((filename) => (
            <PendingTile key={`pending-${filename}`} filename={filename} ratio="portrait" />
          ))}
          {slotsLeft > 0 && !locked && !inFlight ? (
            <AddPhotoTile slotsLeft={slotsLeft} busy={creating} onFiles={(files) => void handleFiles(files)} />
          ) : null}
        </TileGrid>
      ) : null}
      {/* Once a photo is in, the next one is added from the tile at the end of the row,
          so the photos stay where they are instead of the drop area pushing them down. */}
      {references.length === 0 && !inFlight && slotsLeft > 0 && !locked ? (
        <Dropzone
          title={t("references.dropzone_title")}
          hint={tCount("references.slots_left", slotsLeft)}
          browseLabel={t("references.browse")}
          inputLabel={t("references.add_alt")}
          accept={REFERENCE_TYPES}
          multiple
          // Only a create started from the name holds the drop: a picked photo shows as
          // a pending tile at once instead.
          busy={creating}
          onFiles={(files) => void handleFiles(files)}
        />
      ) : null}
      <Refusals refusals={refusals} />
    </div>
  );
}

/** One line per file that was not added, under the photos. */
function Refusals({ refusals }: { refusals: string[] }) {
  if (refusals.length === 0) return null;
  return (
    <ErrorText>
      {refusals.map((refusal) => (
        <span key={refusal} className="block">
          {refusal}
        </span>
      ))}
    </ErrorText>
  );
}

/**
 * Moves focus once a removed tile is gone: to the Remove button that took its place,
 * else to the add-photo control, else to the last Remove button. Without it focus falls
 * to the page, and the next Tab starts from the top.
 *
 * Returns the call that arms it; pass `null` to disarm after a failed removal.
 */
function useFocusAfterRemoval(containerRef: RefObject<HTMLElement | null>, presentIds: string[]) {
  const pending = useRef<{ id: string; index: number } | null>(null);
  const present = presentIds.join(" ");
  useEffect(() => {
    const removal = pending.current;
    const container = containerRef.current;
    if (!removal || !container || present.split(" ").includes(removal.id)) return;
    pending.current = null;
    const removeButtons = Array.from(container.querySelectorAll<HTMLElement>("[data-remove-tile]"));
    const next =
      removeButtons[removal.index] ??
      container.querySelector<HTMLElement>('input[type="file"]:not(:disabled)') ??
      removeButtons.at(-1);
    next?.focus();
  }, [containerRef, present]);
  return (id: string | null, index: number) => {
    pending.current = id === null ? null : { id, index };
  };
}

/** The last tile of the reference row: pick or drop more photos, up to the four slots. */
function AddPhotoTile({ slotsLeft, busy, onFiles }: { slotsLeft: number; busy: boolean; onFiles: (files: FileList) => void }) {
  const [over, setOver] = useState(false);
  return (
    <label
      className={cn(
        "grid aspect-[3/4] cursor-pointer place-content-center justify-items-center gap-1 rounded-2 border border-dashed border-border-strong p-2 text-center text-muted-foreground hover:bg-muted hover:text-foreground has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring",
        over && "bg-muted text-foreground",
        busy && "pointer-events-none opacity-60",
      )}
      onDragOver={(event) => {
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        if (event.dataTransfer.files.length > 0) onFiles(event.dataTransfer.files);
      }}
    >
      <Plus aria-hidden className="size-(--icon-size-md)" />
      <span className="text-200 font-medium">{t("references.add_photo")}</span>
      <span className="text-caption">{tCount("references.slots_left", slotsLeft)}</span>
      <input
        type="file"
        className="sr-only"
        accept={REFERENCE_TYPES}
        multiple
        disabled={busy}
        aria-label={t("references.add_alt")}
        onChange={(event) => {
          if (event.target.files && event.target.files.length > 0) onFiles(event.target.files);
          event.target.value = "";
        }}
      />
    </label>
  );
}

/** The creator's own images, 10 to 200. Captioning starts at Continue. */
function UploadedImages({ workflowId, count, locked, refresh, setSaveState, setError, setUploading }: ImagesProps & { workflowId: string; count: number }) {
  const { status, items, error: loadError, reload } = useDatasetItems(workflowId);
  const uploads = useImageUploads(async (file) => {
    await uploadItems(workflowId, [file]);
    // Re-read as each image lands, so the stage rail counts it before the batch ends.
    void refresh();
  });
  const [refusals, setRefusals] = useState<string[]>([]);
  const tilesRef = useRef<HTMLDivElement>(null);
  const focusAfterRemoval = useFocusAfterRemoval(tilesRef, items.map((item) => item.id));

  async function handleFiles(fileList: FileList) {
    const files = Array.from(fileList);
    const tooLarge = files.filter((file) => file.size > MAX_UPLOAD_BYTES);
    const screened = await screenImageFiles(
      files.filter((file) => file.size <= MAX_UPLOAD_BYTES),
      { types: UPLOAD_CONTENT_TYPES, label: t("upload.accepted_types") },
    );
    const accepted = screened.accepted.slice(0, Math.max(0, MAX_UPLOADED_IMAGES - count));
    setError(null);
    // Named before anything is sent: the route rejects the same files, but only this
    // says which file and why, without an error reference.
    const refused = [
      ...(tooLarge.length > 0
        ? [t("upload.too_large_error", { files: tooLarge.map((file) => file.name).join(", "), limit: MAX_UPLOAD_MEGABYTES })]
        : []),
      ...screened.refusals,
    ];
    setRefusals(refused);
    if (accepted.length > 0) {
      setSaveState("saving");
      setUploading(true);
      try {
        await uploads.upload(accepted);
        // A refused file is named under the drop area, so the header does not repeat it.
        setSaveState(refused.length > 0 ? "idle" : "saved");
      } catch (cause) {
        setSaveState("idle");
        setError({ cause, fallback: "upload.upload_error", place: "images" });
      } finally {
        reload();
        await refresh();
        setUploading(false);
      }
    }
  }

  async function handleRemove(itemId: string, index: number) {
    setError(null);
    focusAfterRemoval(itemId, index);
    try {
      await deleteItem(itemId);
      reload();
      await refresh();
    } catch (cause) {
      focusAfterRemoval(null, index);
      setError({ cause, fallback: "upload.remove_error", place: "images" });
    }
  }

  if (status === "loading") return <SkeletonTiles count={6} />;
  if (status === "error") {
    return (
      <ErrorState title={errorMessage(loadError, "upload.load_error")} correlationId={errorCorrelationId(loadError)} onRetry={reload} />
    );
  }

  return (
    <div ref={tilesRef} className="contents">
      {items.length > 0 || uploads.uploading ? (
        <TileGrid size="sm">
          {items.map((item, index) => (
            <Tile
              key={item.id}
              imageUrl={item.url}
              imageAlt={item.label ?? t("upload.untitled_image")}
              tone={tileTone(index)}
              below={
                locked ? null : (
                  <span className="flex">
                    <Button size="sm" variant="danger" data-remove-tile onClick={() => void handleRemove(item.id, index)}>
                      {t("upload.remove")}
                    </Button>
                  </span>
                )
              }
            />
          ))}
          {uploads.pending.map((filename) => (
            <PendingTile key={`pending-${filename}`} filename={filename} ratio="square" />
          ))}
        </TileGrid>
      ) : null}
      {locked || count >= MAX_UPLOADED_IMAGES ? null : (
        <UploadDrop disabled={false} nameFirst={false} busy={uploads.uploading} count={count} uploads={uploads} onFiles={(files) => void handleFiles(files)} />
      )}
      <Refusals refusals={refusals} />
    </div>
  );
}

function UploadDrop({
  disabled,
  nameFirst,
  busy,
  count,
  uploads,
  onFiles,
}: {
  disabled: boolean;
  /** The new-LoRA screen has no name yet, which is why the drop is greyed out. */
  nameFirst: boolean;
  busy: boolean;
  count: number;
  uploads: ReturnType<typeof useImageUploads> | null;
  onFiles: (files: FileList) => void;
}) {
  return (
    <Dropzone
      title={t("upload.dropzone_title")}
      hint={withNameFirst(nameFirst, t("upload.dropzone_hint", { limit: MAX_UPLOAD_MEGABYTES }))}
      browseLabel={t("upload.browse")}
      inputLabel={t("upload.browse")}
      accept={UPLOAD_TYPES}
      multiple
      disabled={disabled}
      busy={busy}
      onFiles={onFiles}
    >
      {uploads?.uploading ? (
        <ProgressBar
          className="max-w-[calc(var(--spacing-6)*4)]"
          value={(uploads.done / Math.max(uploads.total, 1)) * 100}
          label={t("upload.batch_progress", { done: uploads.done, total: uploads.total })}
        />
      ) : (
        <span className="text-caption text-muted-foreground tabular-nums">{tCount("upload.image_count", count)}</span>
      )}
    </Dropzone>
  );
}

function PendingTile({ filename, ratio }: { filename: string; ratio: "portrait" | "square" }) {
  return (
    <Tile
      ratio={ratio}
      imageAlt={filename}
      tone="empty"
      busy
      meta={<Badge intent="info">{t("upload.status_uploading")}</Badge>}
      below={<span className="font-mono text-caption break-all">{filename}</span>}
    />
  );
}
