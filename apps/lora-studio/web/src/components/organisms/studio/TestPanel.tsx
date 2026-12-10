import { useEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode, RefObject } from "react";

import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { Chip } from "@/components/atoms/Chip";
import { Input } from "@/components/atoms/Input";
import { Label } from "@/components/atoms/Label";
import { Select } from "@/components/atoms/Select";
import { Skeleton } from "@/components/atoms/Skeleton";
import { Textarea } from "@/components/atoms/Textarea";
import { ActionError } from "@/components/molecules/ActionError";
import { useConfirm } from "@/components/molecules/ConfirmDialog";
import { Dropzone } from "@/components/molecules/Dropzone";
import { Disclosure } from "@/components/molecules/Disclosure";
import { ErrorState } from "@/components/molecules/ErrorState";
import { Field } from "@/components/molecules/Field";
import { SkeletonTiles } from "@/components/molecules/SkeletonGroup";
import { t, tCount } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { cn } from "@/lib/cn";
import { errorCorrelationId, errorMessage } from "@/lib/error-message";
import { formatDateTime } from "@/lib/format-date";
import { useNow } from "@/lib/use-now";
import { runViewTransition } from "@/lib/view-transition";
import {
  SAMPLERS,
  createPreview,
  deletePreviewBatch,
  setListedRenders,
  suggestPrompt,
} from "@/services/preview";
import type { PreviewBatch } from "@/services/preview";
import type { Family, TrainingTarget } from "@/services/training";
import { useJobsInFlight } from "@/store/jobs";
import { useConnections } from "@/lib/use-connections";

/** What the Test section needs of a target; Train passes its target, Publish its deliverable. */
export type TestTarget = Pick<
  TrainingTarget,
  "id" | "family" | "checkpointId" | "checkpointDisplay"
>;

import {
  SWEEP_WEIGHTS,
  batchErrorMessage,
  composeSweepRenders,
  drawSeed,
  isBatchGenerating,
} from "../wizard/preview-model";
import { estimatePreview, formatMinutes } from "../wizard/training-model";
import { useDatasetItems } from "../wizard/use-dataset-items";
import { usePreviews } from "../wizard/use-previews";
import { readReferenceImage } from "./reference-image";
import type { ReferenceImage } from "./reference-image";
import { workerActivity } from "./worker-activity";
import { WorkerActivityLine } from "./WorkerActivityLine";
import { ConnectAction } from "./ConnectAction";

const RENDER_DEFAULTS: Record<
  Family,
  { cfg: number; steps: number; sampler: string }
> = {
  sdxl: { cfg: 7.0, steps: 30, sampler: "dpmpp_2m_karras" },
  flux: { cfg: 3.5, steps: 28, sampler: "flowmatch" },
  krea: { cfg: 3.5, steps: 28, sampler: "flowmatch" },
};

/** Phrases a chip adds to the creator's own words. */
const IDEAS: MessageKey[] = [
  "test.idea_portrait",
  "test.idea_full_body",
  "test.idea_outdoors",
  "test.idea_night",
  "test.idea_outfit",
  "test.idea_action",
];

/** How often a waiting render's clock ticks. */
const ACTIVITY_CLOCK_MS = 1000;
const SIZES = ["1024x1024", "896x1152", "1152x896"] as const;
/** How many recent rows the panel keeps on screen. */
const SHOWN_ROWS = 8;

/**
 * The Review stage's test form and results. The creator says in their own words what the
 * picture should show; Render writes the model's prompt from that and renders it at three
 * weights on one seed. Each result sits beside one of their training photos, and they pick
 * which renders go on the listing. The sampler settings and a reference photo sit behind
 * Advanced. `decision` draws the stage's verdict once there is something to judge.
 */
export function TestPanel({
  workflowId,
  name,
  triggerWord,
  target,
  decision,
}: {
  workflowId: string;
  /** The LoRA's name, as the question asks it. */
  name?: string;
  triggerWord: string | null;
  target: TestTarget;
  decision?: (picked: number) => ReactNode;
}) {
  const connections = useConnections();
  const { status, batches, error: loadError, reload } = usePreviews(workflowId);
  const { items } = useDatasetItems(workflowId);
  const { reload: reloadJobs } = useJobsInFlight();
  const descriptionField = useRef<HTMLTextAreaElement>(null);
  const tags = target.family === "sdxl";
  const defaults = RENDER_DEFAULTS[target.family];
  const [description, setDescription] = useState("");
  // The model's prompt. "own" once the creator has edited it or Surprise me wrote it, so
  // Render sends it as it is instead of writing a new one from the description.
  const [prompt, setPrompt] = useState(triggerWord ?? "");
  const [promptSource, setPromptSource] = useState<"description" | "own">("description");
  const [promptOpen, setPromptOpen] = useState(false);
  const [reference, setReference] = useState<ReferenceImage | null>(null);
  const [steps, setSteps] = useState(defaults.steps);
  const [cfg, setCfg] = useState(defaults.cfg);
  const [sampler, setSampler] = useState(defaults.sampler);
  const [seed, setSeed] = useState("");
  const [size, setSize] = useState<string>(SIZES[0]);
  const [negative, setNegative] = useState("");
  // Which control started the work in flight, so only that control spins.
  const [busy, setBusy] = useState<"surprise" | "rendering" | null>(null);
  // Which action failed decides where its message sits: under the form, or beside Render.
  const [error, setError] = useState<{
    cause: unknown;
    fallback: MessageKey;
    retry: () => void;
    at: "suggest" | "render";
  } | null>(null);
  // Listing picks the creator changed on this visit, by batch, ahead of the reload.
  const [listedOverrides, setListedOverrides] = useState<ReadonlyMap<string, readonly string[]>>(new Map());
  const [listedError, setListedError] = useState<{ cause: unknown; retry: () => void } | null>(null);

  const estimate = estimatePreview(target.family, SWEEP_WEIGHTS.length, steps);
  const targetBatches = batches.filter((batch) => batch.targetId === target.id);
  // A batch that arrives or leaves swaps the grid inside a view transition, so a new
  // batch lands on top and the older ones slide down (styles/globals.css). Until the
  // swap, the grid keeps drawing the list it had. A status change within the same
  // batches, and the first list loaded, draw at once.
  const batchKey = targetBatches.map((batch) => batch.id).join(" ");
  const [drawn, setDrawn] = useState<{ key: string; source: PreviewBatch[] } | null>(null);
  const changing = drawn !== null && drawn.key !== batchKey;
  if (status === "ready" && !changing && drawn?.source !== batches)
    setDrawn({ key: batchKey, source: batches });
  useEffect(() => {
    if (changing) runViewTransition(() => setDrawn({ key: batchKey, source: batches }));
  }, [changing, batchKey, batches]);
  const shownBatches = changing
    ? drawn.source.filter((batch) => batch.targetId === target.id)
    : targetBatches;
  // Once the renders load, start from the newest one's words and prompt, so a refresh
  // keeps what made the images on screen. Batches arrive newest first. Anything the
  // creator typed before they arrived is kept: any edit counts as restored.
  const [promptRestored, setPromptRestored] = useState(false);
  if (!promptRestored && status === "ready") {
    setPromptRestored(true);
    const newest = targetBatches[0];
    const lastPrompt = newest?.request.renders[0]?.prompt;
    if (lastPrompt) setPrompt(lastPrompt);
    if (newest?.request.description) setDescription(newest.request.description);
    else if (lastPrompt) setPromptSource("own");
  }

  const listedOf = (batch: PreviewBatch) => listedOverrides.get(batch.id) ?? batch.listed;
  const picked = targetBatches.reduce((total, batch) => total + listedOf(batch).length, 0);
  const hasRenders = targetBatches.some((batch) => (batch.results?.renders?.length ?? 0) > 0);
  const photos = items.flatMap((item) => (item.url ? [{ id: item.id, url: item.thumbnailUrl ?? item.url }] : []));

  const sendsOwnPrompt = promptSource === "own" && prompt.trim() !== "";
  const canRender = busy === null && (sendsOwnPrompt || description.trim() !== "" || reference !== null);

  function addIdea(label: MessageKey) {
    const phrase = t(label).toLowerCase();
    setPromptRestored(true);
    setDescription((current) => (current.trim() ? `${current.trim().replace(/,$/, "")}, ${phrase}` : phrase));
    setPromptSource("description");
  }

  async function chooseReference(files: FileList) {
    const file = files[0];
    if (!file) return;
    setError(null);
    try {
      setReference(await readReferenceImage(file));
      setPromptSource("description");
    } catch (cause) {
      setError({ cause, fallback: "test.reference_error", retry: () => void chooseReference(files), at: "suggest" });
    }
  }

  async function surprise() {
    setBusy("surprise");
    setError(null);
    try {
      setPrompt(await suggestPrompt(workflowId, {}));
      setPromptRestored(true);
      setDescription("");
      setPromptSource("own");
      setPromptOpen(true);
    } catch (cause) {
      setError({ cause, fallback: "test.suggest_error", retry: () => void surprise(), at: "suggest" });
    } finally {
      setBusy(null);
    }
  }

  async function render() {
    setBusy("rendering");
    setError(null);
    const words = description.trim();
    try {
      let modelPrompt = prompt.trim();
      if (!sendsOwnPrompt) {
        modelPrompt = await suggestPrompt(workflowId, {
          description: words || undefined,
          reference_image: reference ? { data: reference.data, content_type: reference.contentType } : undefined,
        });
        setPrompt(modelPrompt);
      }
      const [width, height] = size.split("x").map(Number);
      await createPreview(workflowId, {
        target_id: target.id,
        renders: composeSweepRenders(
          { prompt: modelPrompt, negative: negative.trim() || undefined, cfg, steps, sampler, width, height },
          seed.trim() ? Number(seed.trim()) : drawSeed(),
        ),
        ...(words && !sendsOwnPrompt ? { description: words } : {}),
      });
      reload();
      // So the header's jobs menu lists the new render now, not at its next poll.
      reloadJobs();
    } catch (cause) {
      setError({ cause, fallback: "test.render_error", retry: () => void render(), at: "render" });
    } finally {
      setBusy(null);
    }
  }

  async function toggleListed(batch: PreviewBatch, pathname: string) {
    const before = listedOf(batch);
    const next = before.includes(pathname) ? before.filter((listed) => listed !== pathname) : [...before, pathname];
    setListedError(null);
    setListedOverrides((current) => new Map(current).set(batch.id, next));
    try {
      await setListedRenders(workflowId, batch.id, next);
    } catch (cause) {
      setListedOverrides((current) => new Map(current).set(batch.id, before));
      setListedError({ cause, retry: () => void toggleListed(batch, pathname) });
    }
  }

  return (
    <>
      <Card className="grid grid-cols-[minmax(0,1fr)] gap-3">
        <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
          <Label htmlFor="test-description" className="text-300 font-semibold">
            {t("test.ask", { name: name ?? triggerWord ?? "" })}
          </Label>
          <Textarea
            id="test-description"
            ref={descriptionField}
            rows={2}
            value={description}
            placeholder={t("test.ask_placeholder")}
            className="text-300"
            onChange={(event) => {
              setPromptRestored(true);
              setDescription(event.target.value);
              setPromptSource("description");
            }}
            onKeyDown={(event) => {
              // ⌘/Ctrl+Enter renders; a plain Enter stays a new line.
              if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
              event.preventDefault();
              if (canRender) void render();
            }}
          />
          <div role="group" aria-label={t("test.ideas")} className="flex flex-wrap items-center gap-1">
            <span className="text-caption text-muted-foreground">{t("test.add")}</span>
            {IDEAS.map((label) => (
              <Chip key={label} disabled={busy !== null} onClick={() => addIdea(label)}>
                {t("test.add_idea", { idea: t(label) })}
              </Chip>
            ))}
            <Chip disabled={busy !== null && busy !== "surprise"} aria-busy={busy === "surprise"} onClick={() => void surprise()}>
              {t("test.surprise")}
            </Chip>
          </div>
          {error?.at === "suggest" ? (
            <ActionError error={error.cause} fallbackKey={error.fallback} onRetry={error.retry} />
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {connections.runpod ? (
            <Button
              variant="primary"
              className="max-sm:w-full"
              busy={busy === "rendering"}
              disabled={!canRender && busy !== "rendering"}
              onClick={() => void render()}
            >
              {t("test.render_weights", { time: formatMinutes(estimate.seconds) })}
            </Button>
          ) : (
            <ConnectAction service="runpod" />
          )}
          <button
            type="button"
            aria-expanded={promptOpen}
            aria-controls="test-prompt-region"
            className="cursor-pointer border-0 bg-transparent p-[0px] text-200 text-muted-foreground underline underline-offset-2 hover:text-foreground"
            onClick={() => setPromptOpen((open) => !open)}
          >
            {t(promptOpen ? "test.prompt_hide" : "test.prompt_show")}
          </button>
          {error?.at === "render" ? (
            <ActionError error={error.cause} fallbackKey={error.fallback} onRetry={error.retry} />
          ) : null}
        </div>

        {promptOpen ? (
          <div id="test-prompt-region" className="grid grid-cols-[minmax(0,1fr)] gap-1">
            <div className="flex items-baseline justify-between gap-2">
              <Label htmlFor="test-prompt">{t("test.prompt")}</Label>
              <span className="font-mono text-caption text-muted-foreground">
                {tags ? t("test.style_tags") : t("test.style_prose")}
              </span>
            </div>
            <Textarea
              id="test-prompt"
              rows={3}
              value={prompt}
              className={cn(tags && "font-mono")}
              onChange={(event) => {
                setPromptRestored(true);
                setPrompt(event.target.value);
                setPromptSource("own");
              }}
            />
            <p className="m-[0px] text-caption text-muted-foreground">
              {t(sendsOwnPrompt ? "test.prompt_own" : "test.prompt_written")}
            </p>
          </div>
        ) : null}

        <Disclosure summary={t("test.advanced")} defaultOpen={reference !== null}>
          {reference ? (
            <div className="flex items-center gap-2">
              <img
                src={reference.previewUrl}
                alt={t("test.reference_alt")}
                className="size-[calc(var(--control-height)*2)] rounded-control object-cover"
              />
              <span className="min-w-[0px] flex-1 truncate text-caption text-muted-foreground">
                {t("test.reference_hint")}
              </span>
              <Button size="sm" onClick={() => setReference(null)}>
                {t("test.reference_remove")}
              </Button>
            </div>
          ) : (
            <Dropzone
              size="row"
              title={t("test.reference_title")}
              hint={t("test.reference_hint")}
              browseLabel={t("test.reference_browse")}
              inputLabel={t("test.reference_title")}
              accept="image/jpeg,image/png,image/webp"
              disabled={busy !== null}
              onFiles={(files) => void chooseReference(files)}
            />
          )}

        <div className="grid gap-3 sm:grid-cols-3">
          <Field label={t("test.steps")}>
            <Input
              type="number"
              min={1}
              max={100}
              value={steps}
              onChange={(event) => setSteps(Number(event.target.value))}
            />
          </Field>
          <Field label={t("test.cfg")}>
            <Input
              type="number"
              step={0.1}
              min={0}
              max={20}
              value={cfg}
              onChange={(event) => setCfg(Number(event.target.value))}
            />
          </Field>
          <Field label={t("test.sampler")}>
            <Select
              value={sampler}
              onChange={(event) => setSampler(event.target.value)}
            >
              {SAMPLERS[target.family].map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t("test.seed")}>
            <Input
              className="font-mono"
              inputMode="numeric"
              placeholder={t("test.seed_random")}
              value={seed}
              onChange={(event) =>
                setSeed(event.target.value.replace(/\D/g, ""))
              }
            />
          </Field>
          <Field label={t("test.size")}>
            <Select
              value={size}
              onChange={(event) => setSize(event.target.value)}
            >
              {SIZES.map((option) => (
                <option key={option} value={option}>
                  {option.replace("x", " × ")}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t("test.negative")}>
            <Input
              value={negative}
              onChange={(event) => setNegative(event.target.value)}
            />
          </Field>
        </div>
      </Disclosure>

      </Card>

      <Card className="grid grid-cols-[minmax(0,1fr)] gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="m-[0px] text-300 font-semibold">{t("test.results")}</h2>
          {hasRenders ? (
            <span aria-live="polite" className="text-caption text-muted-foreground tabular-nums">
              {tCount("test.picked_count", picked)}
            </span>
          ) : null}
        </div>
        {listedError ? (
          <ActionError error={listedError.cause} fallbackKey="test.listing_error" onRetry={listedError.retry} />
        ) : null}
        {status === "loading" ? (
          <SkeletonTiles count={4} />
        ) : status === "error" ? (
          <ErrorState
            title={errorMessage(loadError, "test.load_error")}
            correlationId={errorCorrelationId(loadError)}
            onRetry={reload}
          />
        ) : shownBatches.length === 0 ? (
          <p className="m-[0px] text-200 text-muted-foreground">{t("test.empty")}</p>
        ) : (
          <ResultRows
            workflowId={workflowId}
            batches={shownBatches}
            photos={photos}
            listedOf={listedOf}
            onToggle={(batch, pathname) => void toggleListed(batch, pathname)}
            onDeleted={reload}
            fallbackFocus={descriptionField}
          />
        )}
      </Card>

      {hasRenders && decision ? decision(picked) : null}
    </>
  );
}

/**
 * Where an unfinished render batch is: waiting for a GPU, starting, loading the model or
 * rendering. The worker's phase comes from the jobs list the top bar polls.
 */
function BatchActivity({ batch }: { batch: PreviewBatch }) {
  const now = useNow(ACTIVITY_CLOCK_MS);
  const { jobs } = useJobsInFlight();
  const job = jobs.find((candidate) => candidate.id === batch.jobId);
  const activity = workerActivity(
    {
      status: job?.status ?? batch.status,
      createdAt: batch.createdAt,
      progress: job?.progress ?? null,
    },
    now,
  );
  if (!activity) return null;
  return <WorkerActivityLine activity={activity} working={t("test.rendering_progress")} />;
}

type Photo = { id: string; url: string };

/** The columns a row's renders fill: one per sweep weight. An older batch fills them in order. */
function isSweep(batch: PreviewBatch, columns: readonly unknown[]) {
  return columns.length === SWEEP_WEIGHTS.length && (batch.results?.renders?.length ?? 0) === SWEEP_WEIGHTS.length;
}

function rendersByColumn(batch: PreviewBatch) {
  const renders = batch.results?.renders ?? [];
  const sweep =
    renders.length === SWEEP_WEIGHTS.length &&
    SWEEP_WEIGHTS.every((weight) => renders.some((render) => render.lora_weight === weight));
  if (!sweep) return renders;
  return SWEEP_WEIGHTS.map((weight) => renders.find((render) => render.lora_weight === weight)!);
}

/**
 * The newest renders first, one row per batch: when it ran, what the creator asked for,
 * one of their training photos to compare against, then the renders. Tapping a render
 * puts it on the listing or takes it off. A settled batch can be deleted; focus then
 * moves to the next row's Delete, else `fallbackFocus`.
 */
function ResultRows({
  workflowId,
  batches,
  photos,
  listedOf,
  onToggle,
  onDeleted,
  fallbackFocus,
}: {
  workflowId: string;
  batches: PreviewBatch[];
  photos: Photo[];
  listedOf: (batch: PreviewBatch) => readonly string[];
  onToggle: (batch: PreviewBatch, pathname: string) => void;
  onDeleted: () => void;
  fallbackFocus: RefObject<HTMLTextAreaElement | null>;
}) {
  const { confirm } = useConfirm();
  // Hidden as soon as the delete succeeds, so the row does not wait for the reload.
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const rowsRef = useRef<HTMLDivElement>(null);
  const focusAfterDelete = useRef<string | null | undefined>(undefined);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ key: string; cause: unknown; retry: () => void } | null>(null);
  const [openPrompts, setOpenPrompts] = useState<ReadonlySet<string>>(new Set());
  // Which training photo each row shows; rows start on different photos.
  const [photoChoice, setPhotoChoice] = useState<ReadonlyMap<string, number>>(new Map());

  const rows = batches.filter((batch) => !removed.has(batch.id)).slice(0, SHOWN_ROWS);

  // Seconds are shown only where two rows on screen would otherwise read the same.
  const rowsPerMinute = new Map<string, number>();
  for (const batch of rows) {
    const minute = formatDateTime(batch.createdAt);
    rowsPerMinute.set(minute, (rowsPerMinute.get(minute) ?? 0) + 1);
  }
  const dateOf = (batch: PreviewBatch) =>
    formatDateTime(batch.createdAt, { seconds: (rowsPerMinute.get(formatDateTime(batch.createdAt)) ?? 0) > 1 });

  const nextDelete = (index: number) =>
    rows.slice(index + 1).find((batch) => !isBatchGenerating(batch))?.id ?? null;

  // Runs after the removed row has left the page. Focus moves only if it went with the
  // row, so a click elsewhere while the request ran is left alone.
  useEffect(() => {
    const key = focusAfterDelete.current;
    if (key === undefined) return;
    focusAfterDelete.current = undefined;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    const successor = Array.from(rowsRef.current?.querySelectorAll<HTMLElement>("[data-delete-key]") ?? []).find(
      (control) => control.dataset.deleteKey === key,
    );
    (successor ?? fallbackFocus.current)?.focus();
  }, [removed, fallbackFocus]);

  async function deleteRow(batch: PreviewBatch, index: number) {
    const date = dateOf(batch);
    const count = batch.results?.renders?.length ?? 0;
    const confirmed = await confirm({
      title: count > 0 ? tCount("test.delete_batch_confirm", count, { date }) : t("test.delete_failed_batch_confirm", { date }),
      body: t(count > 0 ? "test.delete_batch_body" : "test.delete_render_body"),
      confirmLabel: t("test.delete_batch"),
    });
    if (!confirmed) return;
    const run = async () => {
      setDeleting(batch.id);
      setFailure(null);
      try {
        await deletePreviewBatch(workflowId, batch.id);
        focusAfterDelete.current = nextDelete(index);
        runViewTransition(() => setRemoved((current) => new Set(current).add(batch.id)));
        onDeleted();
      } catch (cause) {
        setFailure({ key: batch.id, cause, retry: () => void run() });
      } finally {
        setDeleting(null);
      }
    };
    await run();
  }

  return (
    <div ref={rowsRef} className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <div aria-hidden className="grid grid-cols-4 gap-2 text-caption text-muted-foreground max-sm:hidden">
        <span>{t("test.your_photo")}</span>
        {SWEEP_WEIGHTS.map((weight, index) => (
          <span key={weight} className="tabular-nums">
            {index === 0 ? t("test.weight_column", { weight: weight.toFixed(1) }) : weight.toFixed(1)}
          </span>
        ))}
      </div>
      {rows.map((batch, rowIndex) => {
        const date = dateOf(batch);
        const generating = isBatchGenerating(batch);
        const failed = !generating && batchErrorMessage(batch);
        const modelPrompt = batch.request.renders[0]?.prompt?.trim() ?? "";
        const words = batch.request.description ?? modelPrompt;
        const promptOpen = openPrompts.has(batch.id);
        const photoIndex = photos.length ? (photoChoice.get(batch.id) ?? rowIndex) % photos.length : 0;
        const photo = photos[photoIndex];
        const listed = listedOf(batch);
        return (
          <div
            key={batch.id}
            role="group"
            aria-label={t("test.batch_group", { date })}
            data-render-batch=""
            style={{ "--render-batch-name": `batch-${batch.id}` } as CSSProperties}
            className="grid grid-cols-[minmax(0,1fr)] gap-2"
          >
            <div className="flex min-h-(--control-height-sm) flex-wrap items-start justify-between gap-2">
              <div className="grid min-w-[0px] flex-1 gap-1">
                <span aria-live="polite" className="text-caption text-muted-foreground tabular-nums">
                  {generating ? (
                    <>
                      {`${t("test.rendering")} · `}
                      <BatchActivity batch={batch} />
                    </>
                  ) : (
                    date
                  )}
                </span>
                <p className="m-[0px] text-200 [overflow-wrap:anywhere]">{words}</p>
                {batch.request.description && modelPrompt ? (
                  <>
                    <button
                      type="button"
                      aria-expanded={promptOpen}
                      className="w-fit cursor-pointer border-0 bg-transparent p-[0px] text-caption text-muted-foreground underline underline-offset-2 hover:text-foreground"
                      onClick={() =>
                        setOpenPrompts((current) => {
                          const next = new Set(current);
                          if (next.has(batch.id)) next.delete(batch.id);
                          else next.add(batch.id);
                          return next;
                        })
                      }
                    >
                      {t(promptOpen ? "test.prompt_row_hide" : "test.prompt_row_show")}
                    </button>
                    {promptOpen ? (
                      <p className="m-[0px] whitespace-pre-wrap font-mono text-caption text-muted-foreground [overflow-wrap:anywhere]">
                        {modelPrompt}
                      </p>
                    ) : null}
                  </>
                ) : null}
              </div>
              {generating ? null : (
                <Button
                  variant="danger"
                  size="sm"
                  data-delete-key={batch.id}
                  aria-label={t("test.delete_batch_named", { date })}
                  busy={deleting === batch.id}
                  disabled={deleting !== null && deleting !== batch.id}
                  onClick={() => void deleteRow(batch, rowIndex)}
                >
                  {t("test.delete_batch")}
                </Button>
              )}
            </div>
            {failure?.key === batch.id ? (
              <ActionError error={failure.cause} fallbackKey="test.delete_batch_error" onRetry={failure.retry} />
            ) : null}
            <div className="grid grid-cols-4 gap-2 max-sm:grid-cols-2">
              <div className="grid gap-1">
                {photo ? (
                  <img
                    src={photo.url}
                    alt={t("test.your_photo_alt")}
                    className="aspect-square w-full rounded-control bg-muted object-cover"
                  />
                ) : (
                  <div className="aspect-square w-full rounded-control bg-muted" />
                )}
                {photos.length > 1 ? (
                  <button
                    type="button"
                    className="w-fit cursor-pointer border-0 bg-transparent p-[0px] text-caption text-muted-foreground underline underline-offset-2 hover:text-foreground"
                    onClick={() => setPhotoChoice((current) => new Map(current).set(batch.id, photoIndex + 1))}
                  >
                    {t("test.your_photo_next")}
                  </button>
                ) : (
                  <span className="text-caption text-muted-foreground">{t("test.your_photo")}</span>
                )}
              </div>
              {generating ? (
                batch.request.renders.slice(0, SWEEP_WEIGHTS.length).map((render, index) => (
                  <div key={index} className="grid gap-1">
                    <Skeleton className="aspect-square w-full rounded-control" />
                    <span className="text-caption text-muted-foreground tabular-nums sm:hidden">
                      {t("test.weight_column", { weight: (render.lora_weight ?? 0).toFixed(1) })}
                    </span>
                  </div>
                ))
              ) : failed ? (
                <p className="col-span-3 m-[0px] self-center text-200 text-destructive">{t("test.render_failed")}</p>
              ) : (
                rendersByColumn(batch).map((render, index, columns) => {
                  const on = listed.includes(render.pathname);
                  const weight = render.lora_weight ?? null;
                  return (
                    <div key={render.pathname} className="grid gap-1">
                      <button
                        type="button"
                        aria-pressed={on}
                        aria-label={t(on ? "test.listing_remove" : "test.listing_add", {
                          weight: weight?.toFixed(1) ?? "—",
                          index: index + 1,
                        })}
                        onClick={() => onToggle(batch, render.pathname)}
                        className={cn(
                          "group relative block cursor-pointer overflow-hidden rounded-control border-2 bg-muted p-[0px]",
                          on ? "border-primary" : "border-transparent hover:border-border",
                        )}
                      >
                        <img src={render.url} alt="" className="block aspect-square w-full object-contain" />
                        <span
                          aria-hidden
                          className={cn(
                            "absolute top-1 right-1 inline-flex items-center justify-center rounded-full text-caption font-medium",
                            "h-[28px] min-w-[28px] sm:px-2",
                            on ? "bg-primary text-primary-foreground" : "bg-card/90 text-foreground",
                          )}
                        >
                          <span className="sm:hidden">{on ? "✓" : "+"}</span>
                          <span className="max-sm:hidden">{t(on ? "test.listing_on" : "test.listing_off")}</span>
                        </span>
                      </button>
                      <span className="text-caption text-muted-foreground tabular-nums">
                        {/* The column headers name the weight on a wide screen, for a sweep row. */}
                        {weight === null ? null : (
                          <span className={cn(isSweep(batch, columns) && "sm:hidden")}>
                            {t("test.weight_column", { weight: weight.toFixed(1) })}
                          </span>
                        )}
                      </span>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
