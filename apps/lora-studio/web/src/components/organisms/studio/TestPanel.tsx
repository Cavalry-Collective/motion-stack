import { useEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode, RefObject } from "react";

import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { Input } from "@/components/atoms/Input";
import { Label } from "@/components/atoms/Label";
import { Select } from "@/components/atoms/Select";
import { Skeleton } from "@/components/atoms/Skeleton";
import { Textarea } from "@/components/atoms/Textarea";
import { ActionError } from "@/components/molecules/ActionError";
import { useConfirm } from "@/components/molecules/ConfirmDialog";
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
  rateRender,
  setListedRenders,
  suggestPrompt,
} from "@/services/preview";
import type { PreviewBatch, RenderRating } from "@/services/preview";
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
import { useDatasetItems } from "../wizard/use-dataset-items";
import { usePreviews } from "../wizard/use-previews";
import { PromptBox } from "./PromptBox";
import { RenderRatingControls } from "./RenderRating";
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

/** How often a waiting render's clock ticks. */
const ACTIVITY_CLOCK_MS = 1000;
const SIZES = ["1024x1024", "896x1152", "1152x896"] as const;
/** How many recent rows the panel keeps on screen. */
const SHOWN_ROWS = 8;

/**
 * The Review stage's results and test form. The results come first: training leaves its
 * own renders, and those are what the creator judges first. Under them, the image prompt:
 * the creator says in their own words, or from an image, what the picture should show;
 * Render writes the model's prompt from that and renders it at three weights on one seed.
 * Each result sits beside one of their training photos, and they pick which renders go on
 * the listing. The sampler settings sit behind Advanced. `decision` draws the stage's
 * verdict once there is something to judge.
 */
export function TestPanel({
  workflowId,
  triggerWord,
  target,
  decision,
  onThumbsUp,
}: {
  workflowId: string;
  triggerWord: string | null;
  target: TestTarget;
  decision?: (picked: number, notes: RatingNotes) => ReactNode;
  /** A thumbs-up on a render at this weight, so Review can suggest it as the recommended weight. */
  onThumbsUp?: (weight: number) => void;
}) {
  const connections = useConnections();
  const { status, batches, error: loadError, reload } = usePreviews(workflowId);
  const { items } = useDatasetItems(workflowId);
  const { reload: reloadJobs } = useJobsInFlight();
  const descriptionField = useRef<HTMLTextAreaElement>(null);
  const tags = target.family === "sdxl";
  const defaults = RENDER_DEFAULTS[target.family];
  const [description, setDescription] = useState("");
  // The model's prompt. "own" once the creator has edited it, so
  // Render sends it as it is instead of writing a new one from the description.
  const [prompt, setPrompt] = useState(triggerWord ?? "");
  const [promptSource, setPromptSource] = useState<"description" | "own">("description");
  const [promptOpen, setPromptOpen] = useState(false);
  const [steps, setSteps] = useState(defaults.steps);
  const [cfg, setCfg] = useState(defaults.cfg);
  const [sampler, setSampler] = useState(defaults.sampler);
  const [seed, setSeed] = useState("");
  const [size, setSize] = useState<string>(SIZES[0]);
  const [negative, setNegative] = useState("");
  // Which control started the work in flight, so only that control spins.
  const [busy, setBusy] = useState<"rendering" | null>(null);
  const [error, setError] = useState<{ cause: unknown; fallback: MessageKey; retry: () => void } | null>(null);
  // Listing picks the creator changed on this visit, by batch, ahead of the reload.
  const [listedOverrides, setListedOverrides] = useState<ReadonlyMap<string, readonly string[]>>(new Map());
  const [listedError, setListedError] = useState<{ cause: unknown; retry: () => void } | null>(null);
  // Thumbs and notes changed on this visit, keyed by batch and render, ahead of the reload.
  const [ratingOverrides, setRatingOverrides] = useState<ReadonlyMap<string, RenderRating>>(new Map());
  const [ratingError, setRatingError] = useState<{ cause: unknown; retry: () => void } | null>(null);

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
  const ratingsOf = (batch: PreviewBatch): RenderRating[] => {
    const merged = new Map(batch.ratings.map((rating) => [rating.pathname, rating]));
    for (const [key, rating] of ratingOverrides) if (key.startsWith(`${batch.id}|`)) merged.set(rating.pathname, rating);
    return [...merged.values()].filter((rating) => rating.rating !== null || rating.feedback);
  };
  const notes = countNotes(targetBatches.flatMap(ratingsOf));
  const picked = targetBatches.reduce((total, batch) => total + listedOf(batch).length, 0);
  const hasRenders = targetBatches.some((batch) => (batch.results?.renders?.length ?? 0) > 0);
  const photos = items.flatMap((item) => (item.url ? [{ id: item.id, url: item.thumbnailUrl ?? item.url }] : []));

  const sendsOwnPrompt = promptSource === "own" && prompt.trim() !== "";
  const canRender = busy === null && (sendsOwnPrompt || description.trim() !== "");

  async function render() {
    setBusy("rendering");
    setError(null);
    const words = description.trim();
    try {
      let modelPrompt = prompt.trim();
      if (!sendsOwnPrompt) {
        modelPrompt = await suggestPrompt(workflowId, {
          description: words || undefined,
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
      setError({ cause, fallback: "test.render_error", retry: () => void render() });
    } finally {
      setBusy(null);
    }
  }

  async function rate(batch: PreviewBatch, pathname: string, verdict: Pick<RenderRating, "rating" | "feedback">, weight: number | null) {
    const key = `${batch.id}|${pathname}`;
    const before = ratingsOf(batch).find((rating) => rating.pathname === pathname) ?? null;
    setRatingOverrides((current) => new Map(current).set(key, { pathname, ...verdict }));
    setRatingError(null);
    if (verdict.rating === 1 && before?.rating !== 1 && weight !== null) onThumbsUp?.(weight);
    try {
      await rateRender(workflowId, batch.id, { pathname, ...verdict });
    } catch (cause) {
      setRatingOverrides((current) => new Map(current).set(key, before ?? { pathname, rating: null, feedback: null }));
      setRatingError({ cause, retry: () => void rate(batch, pathname, verdict, weight) });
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
        {ratingError ? (
          <ActionError error={ratingError.cause} fallbackKey="test.rating_error" onRetry={ratingError.retry} />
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
            ratingsOf={ratingsOf}
            onRate={(batch, pathname, verdict, weight) => void rate(batch, pathname, verdict, weight)}
            onDeleted={reload}
            fallbackFocus={descriptionField}
          />
        )}
      </Card>

      <Card className="grid grid-cols-[minmax(0,1fr)] gap-3">
        <PromptBox
          workflowId={workflowId}
          triggerWord={triggerWord}
          label={t("test.image_prompt")}
          value={description}
          placeholder={t("test.ask_placeholder")}
          disabled={busy !== null}
          textareaRef={descriptionField}
          onChange={(value) => {
            setPromptRestored(true);
            setDescription(value);
            setPromptSource("description");
          }}
          onSubmit={() => {
            if (canRender) void render();
          }}
        />

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {connections.runpod ? (
            // Secondary, so the stage's one primary action stays Continue to publish.
            <Button
              className="max-sm:w-full"
              busy={busy === "rendering"}
              disabled={!canRender && busy !== "rendering"}
              onClick={() => void render()}
            >
              {t("test.render")}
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
          {error ? (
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

        <Disclosure summary={t("test.advanced")}>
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

      {hasRenders && decision ? decision(picked, notes) : null}
    </>
  );
}

/**
 * Where an unfinished render batch is: waiting for a GPU, starting, loading the model or
 * rendering. The worker's phase comes from the jobs list the top bar polls.
 */
/** What the creator has said about the renders, for the retrain. */
export type RatingNotes = { notes: number; thumbsDown: number };

function countNotes(ratings: RenderRating[]): RatingNotes {
  return {
    notes: ratings.filter((rating) => rating.feedback).length,
    thumbsDown: ratings.filter((rating) => rating.rating === -1).length,
  };
}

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

/** One row of the grid: a whole batch, or one prompt of a batch that rendered several. */
type ResultRow = { key: string; batch: PreviewBatch; source: PreviewBatch; first: boolean };

/**
 * A batch that rendered several prompts, such as the post-training test, shows one row
 * per prompt. Results line up with the request by position, so each row takes the same
 * positions from both.
 */
function rowsOfBatch(batch: PreviewBatch): ResultRow[] {
  const requested = batch.request.renders;
  const groups: number[][] = [];
  requested.forEach((render, index) => {
    const last = groups.at(-1);
    if (last && requested[last[0]]?.prompt === render.prompt) last.push(index);
    else groups.push([index]);
  });
  const results = batch.results?.renders;
  if (groups.length < 2 || (results && results.length !== requested.length)) {
    return [{ key: batch.id, batch, source: batch, first: true }];
  }
  return groups.map((indices, part) => ({
    key: `${batch.id}:${part}`,
    source: batch,
    first: part === 0,
    batch: {
      ...batch,
      request: { ...batch.request, renders: indices.map((index) => requested[index]!) },
      results: batch.results && results ? { ...batch.results, renders: indices.map((index) => results[index]!) } : batch.results,
    },
  }));
}

/**
 * The newest renders first, one row per batch and prompt: when it ran, what the creator asked for,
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
  ratingsOf,
  onRate,
  onDeleted,
  fallbackFocus,
}: {
  workflowId: string;
  batches: PreviewBatch[];
  photos: Photo[];
  listedOf: (batch: PreviewBatch) => readonly string[];
  onToggle: (batch: PreviewBatch, pathname: string) => void;
  ratingsOf: (batch: PreviewBatch) => RenderRating[];
  onRate: (batch: PreviewBatch, pathname: string, verdict: Pick<RenderRating, "rating" | "feedback">, weight: number | null) => void;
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

  const shownBatches = batches.filter((batch) => !removed.has(batch.id)).slice(0, SHOWN_ROWS);
  const rows = shownBatches.flatMap(rowsOfBatch);

  // Seconds are shown only where two rows on screen would otherwise read the same.
  const rowsPerMinute = new Map<string, number>();
  for (const batch of shownBatches) {
    const minute = formatDateTime(batch.createdAt);
    rowsPerMinute.set(minute, (rowsPerMinute.get(minute) ?? 0) + 1);
  }
  const dateOf = (batch: PreviewBatch) =>
    formatDateTime(batch.createdAt, { seconds: (rowsPerMinute.get(formatDateTime(batch.createdAt)) ?? 0) > 1 });

  const nextDelete = (index: number) =>
    shownBatches.slice(index + 1).find((batch) => !isBatchGenerating(batch))?.id ?? null;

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
      {rows.map(({ key, batch, source, first }, rowIndex) => {
        const date = dateOf(batch);
        const generating = isBatchGenerating(batch);
        const failed = !generating && batchErrorMessage(batch);
        const modelPrompt = batch.request.renders[0]?.prompt?.trim() ?? "";
        const words = batch.request.description ?? modelPrompt;
        const promptOpen = openPrompts.has(key);
        const photoIndex = photos.length ? (photoChoice.get(key) ?? rowIndex) % photos.length : 0;
        const photo = photos[photoIndex];
        const listed = listedOf(batch);
        return (
          <div
            key={key}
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
                          if (next.has(key)) next.delete(key);
                          else next.add(key);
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
              {generating || !first ? null : (
                <Button
                  variant="danger"
                  size="sm"
                  data-delete-key={batch.id}
                  aria-label={t("test.delete_batch_named", { date })}
                  busy={deleting === batch.id}
                  disabled={deleting !== null && deleting !== batch.id}
                  onClick={() => void deleteRow(source, shownBatches.indexOf(source))}
                >
                  {t("test.delete_batch")}
                </Button>
              )}
            </div>
            {first && failure?.key === batch.id ? (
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
                    onClick={() => setPhotoChoice((current) => new Map(current).set(key, photoIndex + 1))}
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
                  const verdict = ratingsOf(batch).find((rating) => rating.pathname === render.pathname) ?? null;
                  return (
                    <div key={render.pathname} className="grid content-start gap-1">
                      {/* The image and its rating overlay share a box, so the overlay covers the image only. */}
                      <div className="group/tile relative grid content-start pointer-coarse:gap-1">
                        {/* The frame is an inset outline, so a framed render is the same size as the photo beside it. */}
                        <div
                          className={cn(
                            "overflow-hidden rounded-control bg-muted [outline-offset:-2px]",
                            on ? "[outline:2px_solid_var(--primary)]" : "group-hover/tile:[outline:2px_solid_var(--border)]",
                          )}
                        >
                          <img src={render.url} alt="" className="block aspect-square w-full object-contain" />
                        </div>
                        <RenderRatingControls
                          verdict={verdict}
                          weight={weight?.toFixed(1) ?? String(index + 1)}
                          onRate={(next) => onRate(batch, render.pathname, next, weight)}
                        />
                        {/* Its own button, above the rating overlay, so picking and rating never share a click. */}
                        <button
                          type="button"
                          aria-pressed={on}
                          aria-label={t(on ? "test.listing_remove" : "test.listing_add", {
                            weight: weight?.toFixed(1) ?? "—",
                            index: index + 1,
                          })}
                          onClick={() => onToggle(batch, render.pathname)}
                          className={cn(
                            "absolute top-1 right-1 z-[1] inline-flex cursor-pointer items-center justify-center rounded-full border-0 text-caption font-medium",
                            "h-[28px] min-w-[28px] sm:px-2",
                            on ? "bg-primary text-primary-foreground" : "bg-card/90 text-foreground hover:bg-card",
                          )}
                        >
                          <span aria-hidden className="sm:hidden">{on ? "✓" : "+"}</span>
                          <span aria-hidden className="max-sm:hidden">{t(on ? "test.listing_on" : "test.listing_off")}</span>
                        </button>
                      </div>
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
