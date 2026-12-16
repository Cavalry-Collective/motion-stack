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

/** A finished training run: one version of the LoRA, with its own renders and ratings. */
export type LoraVersion = { runId: string; runNumber: number; createdAt: string };

type VersionSection = { version: LoraVersion | null; batches: PreviewBatch[] };

/**
 * The renders grouped by the version they were made with, newest version first. A
 * render whose version is not a finished run sits with the newest, where it was made.
 */
function groupByVersion(batches: PreviewBatch[], versions: readonly LoraVersion[]): VersionSection[] {
  if (versions.length === 0) return [{ version: null, batches }];
  const known = new Set(versions.map((version) => version.runId));
  return versions
    .map((version, index) => ({
      version,
      batches: batches.filter(
        (batch) => batch.request.run_id === version.runId || (index === 0 && !known.has(batch.request.run_id ?? "")),
      ),
    }))
    .filter((section, index) => index === 0 || section.batches.length > 0);
}

/**
 * The Review stage's results and test form. The results come first: training leaves its
 * own renders, and those are what the creator judges first. Under them, the image prompt:
 * the creator says in their own words, or from an image, what the picture should show;
 * Render writes the model's prompt from that and renders it at three weights on one seed.
 * Each result sits beside one of their training photos, where it is rated for the next
 * version. The sampler settings sit behind Advanced. `decision` draws the stage's
 * verdict once there is something to judge.
 */
export function TestPanel({
  workflowId,
  triggerWord,
  target,
  decision,
  onThumbsUp,
  versions = [],
  shippedRunId = null,
  shippedEpoch = null,
  onShip,
  onSummary,
}: {
  workflowId: string;
  triggerWord: string | null;
  target: TestTarget;
  decision?: (notes: RatingNotes) => ReactNode;
  /** A thumbs-up on a render at this weight, so Review can suggest it as the recommended weight. */
  onThumbsUp?: (weight: number) => void;
  /** The target's finished runs, newest first. Renders group under the version that made them. */
  versions?: readonly LoraVersion[];
  /** The version Publish ships; null means the newest. */
  shippedRunId?: string | null;
  /** The shipped version's checkpoint, by epoch; null means its last. */
  shippedEpoch?: number | null;
  /** Ships a version, or one of its earlier checkpoints. */
  onShip?: (runId: string | null, epoch: number | null) => Promise<void>;
  /** The newest version's rating counts, so Review can ask before moving on with renders unrated. */
  onSummary?: (summary: RatingSummary) => void;
}) {
  const connections = useConnections();
  const { status, batches, error: loadError, reload } = usePreviews(workflowId);
  const { items } = useDatasetItems(workflowId);
  const { reload: reloadJobs } = useJobsInFlight();
  const descriptionField = useRef<HTMLTextAreaElement>(null);
  // Where focus goes when the last deletable batch leaves; the prompt box may be folded away.
  const resultsHeading = useRef<HTMLHeadingElement>(null);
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

  const ratingsOf = (batch: PreviewBatch): RenderRating[] => {
    const merged = new Map(batch.ratings.map((rating) => [rating.pathname, rating]));
    for (const [key, rating] of ratingOverrides) if (key.startsWith(`${batch.id}|`)) merged.set(rating.pathname, rating);
    return [...merged.values()].filter((rating) => rating.rating !== null || rating.feedback);
  };
  // Which checkpoint each version shows, by run; unset shows the one that ships, else the last.
  const [viewedEpochs, setViewedEpochs] = useState<ReadonlyMap<string, number>>(new Map());
  const versionShips = (runId: string, latest: boolean) => (shippedRunId ? shippedRunId === runId : latest);
  /** The checkpoint of this version that ships, or null when another version ships. */
  const shippedEpochOf = (runId: string, latest: boolean, last: number | null) =>
    versionShips(runId, latest) ? ((shippedRunId ? shippedEpoch : null) ?? last) : null;
  const viewedEpochOf = (runId: string, latest: boolean, epochs: number[]) => {
    const last = epochs.at(-1) ?? null;
    const picked = viewedEpochs.get(runId) ?? shippedEpochOf(runId, latest, last) ?? last;
    return picked !== null && epochs.includes(picked) ? picked : last;
  };
  const sections = groupByVersion(shownBatches, versions);
  // The notes for a retrain are the newest version's: an older version's were already acted on.
  // Of its training test, only the checkpoint on screen counts.
  const latestSection = groupByVersion(targetBatches, versions)[0];
  const latestBatches = (latestSection?.batches ?? []).map((batch) => {
    const epochs = checkpointEpochs(batch);
    const viewed = latestSection?.version ? viewedEpochOf(latestSection.version.runId, true, epochs) : null;
    return viewed !== null ? atCheckpoint(batch, viewed) : batch;
  });
  const notes = countNotes(latestBatches.flatMap(ratingsOf));
  const rated = new Set(latestBatches.flatMap((batch) => ratingsOf(batch).map((rating) => `${batch.id}|${rating.pathname}`)));
  const settled = latestBatches
    .filter((batch) => !isBatchGenerating(batch))
    .flatMap((batch) => (batch.results?.renders ?? []).map((render) => `${batch.id}|${render.pathname}`));
  const unrated = settled.filter((key) => !rated.has(key)).length;
  const total = settled.length;
  useEffect(() => {
    onSummary?.({ ...notes, unrated, total });
  }, [onSummary, notes.notes, notes.thumbsDown, unrated, total]); // eslint-disable-line react-hooks/exhaustive-deps -- the counts stand for `notes`.
  const [shipping, setShipping] = useState<string | null>(null);
  const [shipError, setShipError] = useState<{ cause: unknown; retry: () => void } | null>(null);
  async function ship(runId: string | null, epoch: number | null) {
    if (!onShip) return;
    const key = `${runId ?? "latest"}:${epoch ?? "last"}`;
    setShipping(key);
    setShipError(null);
    try {
      await onShip(runId, epoch);
    } catch (cause) {
      setShipError({ cause, retry: () => void ship(runId, epoch) });
    } finally {
      setShipping(null);
    }
  }
  const shipControl = (version: LoraVersion, latest: boolean, epochs: number[]) => {
    const last = epochs.at(-1) ?? null;
    const viewed = viewedEpochOf(version.runId, latest, epochs);
    const ships = shippedEpochOf(version.runId, latest, last);
    const earlier = viewed !== null && viewed !== last;
    if (versionShips(version.runId, latest) && ships === viewed) {
      return (
        <span className="text-caption text-muted-foreground">
          {earlier ? t("review_stage.epoch_ships", { epoch: viewed }) : t("review_stage.version_ships")}
        </span>
      );
    }
    if (!onShip) return null;
    // Shipping the newest's last checkpoint goes back to following the newest, so a later
    // version ships by default again. An earlier checkpoint always names its run.
    const runId = latest && !earlier ? null : version.runId;
    const epoch = earlier ? viewed : null;
    const key = `${runId ?? "latest"}:${epoch ?? "last"}`;
    return (
      <Button size="sm" busy={shipping === key} disabled={shipping !== null} onClick={() => void ship(runId, epoch)}>
        {earlier ? t("review_stage.ship_epoch", { epoch: viewed }) : t("review_stage.ship_version")}
      </Button>
    );
  };
  /**
   * A version's renders: its training test compared across checkpoints, when it saved more
   * than one, then the rows at the checkpoint picked there.
   */
  const versionBody = (version: LoraVersion, latest: boolean, sectionBatches: PreviewBatch[]) => {
    const training = sectionBatches.find((batch) => checkpointEpochs(batch).length > 1);
    const epochs = training ? checkpointEpochs(training) : [];
    const viewed = viewedEpochOf(version.runId, latest, epochs);
    const shown = sectionBatches.map((batch) =>
      viewed !== null && checkpointEpochs(batch).length > 0 ? atCheckpoint(batch, viewed) : batch,
    );
    return (
      <>
        {training && viewed !== null ? (
          <CheckpointComparison
            batch={training}
            epochs={epochs}
            viewed={viewed}
            ships={shippedEpochOf(version.runId, latest, epochs.at(-1) ?? null)}
            onView={(epoch) => setViewedEpochs((current) => new Map(current).set(version.runId, epoch))}
          />
        ) : null}
        {shown.length > 0 ? resultRows(shown) : <p className="m-[0px] text-200 text-muted-foreground">{t("test.empty")}</p>}
      </>
    );
  };
  const resultRows = (sectionBatches: PreviewBatch[]) => (
    <ResultRows
      workflowId={workflowId}
      batches={sectionBatches}
      ratingsOf={ratingsOf}
      onRate={(batch, pathname, verdict, weight) => void rate(batch, pathname, verdict, weight)}
      onDeleted={reload}
      fallbackFocus={resultsHeading}
    />
  );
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

  return (
    <>
      <Card className="grid grid-cols-[minmax(0,1fr)] gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 ref={resultsHeading} tabIndex={-1} className="m-[0px] text-300 font-semibold outline-none">{t("test.results")}</h2>
          {photos.length > 0 ? <PhotoReference photos={photos} /> : null}
        </div>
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
          <>
            {shipError ? <ActionError error={shipError.cause} fallbackKey="review_stage.ship_error" onRetry={shipError.retry} /> : null}
            {sections.map(({ version, batches: sectionBatches }, index) =>
              !version ? (
                <div key="all">{resultRows(sectionBatches)}</div>
              ) : index === 0 ? (
                <section key={version.runId} aria-label={t("review_stage.version", { number: version.runNumber })} className="grid grid-cols-[minmax(0,1fr)] gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="m-[0px] text-200 font-semibold">
                      {t("review_stage.version", { number: version.runNumber })}
                      <span className="text-caption font-normal text-muted-foreground">{` · ${t("review_stage.version_latest")}`}</span>
                    </h3>
                    {shipControl(version, true, sectionEpochs(sectionBatches))}
                  </div>
                  {versionBody(version, true, sectionBatches)}
                </section>
              ) : (
                <Disclosure key={version.runId} summary={t("review_stage.version", { number: version.runNumber })}>
                  <div className="grid grid-cols-[minmax(0,1fr)] gap-3 pt-2">
                    <div className="flex justify-end">{shipControl(version, false, sectionEpochs(sectionBatches))}</div>
                    {versionBody(version, false, sectionBatches)}
                  </div>
                </Disclosure>
              ),
            )}
          </>
        )}
      </Card>

      {hasRenders && decision ? decision(notes) : null}

      <Card className="grid grid-cols-[minmax(0,1fr)] gap-3">
        {/* Folded: the trainer's test answers most questions; this is for anything else. */}
        <Disclosure summary={t("test.own_render")} className="border-t-[0px] pt-[0px]">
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
        </Disclosure>
      </Card>
    </>
  );
}

/**
 * Where an unfinished render batch is: waiting for a GPU, starting, loading the model or
 * rendering. The worker's phase comes from the jobs list the top bar polls.
 */
/** What the creator has said about the renders, for the retrain. */
export type RatingNotes = { notes: number; thumbsDown: number };
/** The notes, plus how many of the newest version's renders are not rated yet. */
export type RatingSummary = RatingNotes & { unrated: number; total: number };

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

/** One training photo to judge the renders against, shown once for the whole page. */
function PhotoReference({ photos }: { photos: Photo[] }) {
  const [index, setIndex] = useState(0);
  const photo = photos[index % photos.length];
  return (
    <div className="flex items-center gap-2">
      <img src={photo.url} alt={t("test.your_photo_alt")} className="size-[56px] rounded-control bg-muted object-cover" />
      <span className="grid gap-[2px] text-caption text-muted-foreground">
        {t("test.your_photo")}
        {photos.length > 1 ? (
          <button
            type="button"
            className="w-fit cursor-pointer border-0 bg-transparent p-[0px] text-caption text-muted-foreground underline underline-offset-2 hover:text-foreground"
            onClick={() => setIndex((current) => current + 1)}
          >
            {t("test.your_photo_next")}
          </button>
        ) : null}
      </span>
    </div>
  );
}

function rendersByColumn(batch: PreviewBatch) {
  const renders = batch.results?.renders ?? [];
  const sweep =
    renders.length === SWEEP_WEIGHTS.length &&
    SWEEP_WEIGHTS.every((weight) => renders.some((render) => render.lora_weight === weight));
  if (!sweep) return renders;
  return SWEEP_WEIGHTS.map((weight) => renders.find((render) => render.lora_weight === weight)!);
}

/** The checkpoint a row's renders came from, when it was not simply the run's last. */
function batchEpoch(batch: PreviewBatch): number | undefined {
  return batch.request.epoch ?? (batch.request.source === "training" ? batch.request.renders[0]?.epoch : undefined);
}

/** The checkpoints a training test was rendered at, oldest first; empty for any other batch. */
function checkpointEpochs(batch: PreviewBatch): number[] {
  const epochs = batch.request.renders.flatMap((render) => (render.epoch ? [render.epoch] : []));
  return [...new Set(epochs)].sort((a, b) => a - b);
}

/** The checkpoints a version's training test compares, or none. */
function sectionEpochs(batches: PreviewBatch[]): number[] {
  const training = batches.find((batch) => checkpointEpochs(batch).length > 1);
  return training ? checkpointEpochs(training) : [];
}

/** One checkpoint's renders of a training test. Results line up with the request by position. */
function atCheckpoint(batch: PreviewBatch, epoch: number): PreviewBatch {
  const indices = batch.request.renders.flatMap((render, index) => (render.epoch === epoch ? [index] : []));
  const results = batch.results?.renders;
  return {
    ...batch,
    request: { ...batch.request, renders: indices.map((index) => batch.request.renders[index]!) },
    results:
      batch.results && results?.length === batch.request.renders.length
        ? { ...batch.results, renders: indices.map((index) => results[index]!) }
        : batch.results,
  };
}

/** The weight the checkpoints are compared at: the middle of the sweep. */
const COMPARISON_WEIGHT = SWEEP_WEIGHTS[Math.floor(SWEEP_WEIGHTS.length / 2)]!;

/**
 * The training test's prompts at each saved checkpoint, side by side at one weight. Later
 * checkpoints look more like the photos; past a point they copy them. Picking a column
 * shows that checkpoint's renders below, where it can be rated and shipped.
 */
function CheckpointComparison({
  batch,
  epochs,
  viewed,
  ships,
  onView,
}: {
  batch: PreviewBatch;
  epochs: number[];
  viewed: number;
  ships: number | null;
  onView: (epoch: number) => void;
}) {
  const columns = epochs.map((epoch) => {
    const checkpoint = atCheckpoint(batch, epoch);
    const results = checkpoint.results?.renders ?? [];
    const prompts = [...new Set(checkpoint.request.renders.map((render) => render.prompt))];
    const images = prompts.map((prompt) => {
      const indices = checkpoint.request.renders.flatMap((render, index) => (render.prompt === prompt ? [index] : []));
      const index = indices.find((each) => checkpoint.request.renders[each]?.lora_weight === COMPARISON_WEIGHT) ?? indices[0]!;
      return results[index] ?? null;
    });
    return { epoch, images };
  });
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
      <div className="grid gap-[2px]">
        <h4 className="m-[0px] text-200 font-semibold">{t("review_stage.checkpoints")}</h4>
        <p className="m-[0px] text-caption text-muted-foreground">
          {t("review_stage.checkpoints_hint", { weight: COMPARISON_WEIGHT.toFixed(1) })}
        </p>
      </div>
      <div role="radiogroup" aria-label={t("review_stage.checkpoints")} className="max-w-[720px] overflow-x-auto">
        <div className="grid auto-cols-[minmax(88px,1fr)] grid-flow-col gap-2 pb-1">
          {columns.map(({ epoch, images }) => {
            const selected = epoch === viewed;
            return (
              <button
                key={epoch}
                type="button"
                role="radio"
                aria-checked={selected}
                className={cn(
                  "grid cursor-pointer content-start gap-1 rounded-control border border-transparent bg-transparent p-1 text-left",
                  "hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring",
                  selected && "border-ring bg-accent",
                )}
                onClick={() => onView(epoch)}
              >
                {images.map((image, index) =>
                  image ? (
                    <img key={image.pathname} src={image.url} alt="" className="block aspect-square w-full rounded-control bg-muted object-cover" />
                  ) : (
                    <span key={index} className="block aspect-square w-full rounded-control bg-muted" />
                  ),
                )}
                <span className={cn("text-caption tabular-nums", selected ? "font-semibold text-foreground" : "text-muted-foreground")}>
                  {t("review_stage.epoch", { epoch })}
                  {ships === epoch ? ` · ${t("review_stage.epoch_ships_short")}` : null}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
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
 * The newest renders first, one row per batch and prompt: when it ran, what the creator
 * asked for, then the renders at each weight, each rated where it sits. A settled batch can be deleted; focus then
 * moves to the next row's Delete, else `fallbackFocus`.
 */
function ResultRows({
  workflowId,
  batches,
  ratingsOf,
  onRate,
  onDeleted,
  fallbackFocus,
}: {
  workflowId: string;
  batches: PreviewBatch[];
  ratingsOf: (batch: PreviewBatch) => RenderRating[];
  onRate: (batch: PreviewBatch, pathname: string, verdict: Pick<RenderRating, "rating" | "feedback">, weight: number | null) => void;
  onDeleted: () => void;
  fallbackFocus: RefObject<HTMLElement | null>;
}) {
  const { confirm } = useConfirm();
  // Hidden as soon as the delete succeeds, so the row does not wait for the reload.
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const rowsRef = useRef<HTMLDivElement>(null);
  const focusAfterDelete = useRef<string | null | undefined>(undefined);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ key: string; cause: unknown; retry: () => void } | null>(null);
  const [openPrompts, setOpenPrompts] = useState<ReadonlySet<string>>(new Set());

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
      {rows.map(({ key, batch, source, first }) => {
        const date = dateOf(batch);
        const generating = isBatchGenerating(batch);
        const failed = !generating && batchErrorMessage(batch);
        const modelPrompt = batch.request.renders[0]?.prompt?.trim() ?? "";
        const words = batch.request.description ?? modelPrompt;
        const promptOpen = openPrompts.has(key);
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
                    [
                      t(batch.request.source === "training" ? "test.source_training" : "test.source_own"),
                      ...(batchEpoch(batch) ? [t("review_stage.epoch", { epoch: batchEpoch(batch)! })] : []),
                      date,
                    ].join(" · ")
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
            {/* Capped, so three renders stay comparable at a glance instead of filling a wide screen. */}
            <div className="grid max-w-[720px] grid-cols-3 gap-2">
              {generating ? (
                batch.request.renders.slice(0, SWEEP_WEIGHTS.length).map((render, index) => (
                  <div key={index} className="grid gap-1">
                    <Skeleton className="aspect-square w-full rounded-control" />
                    <span className="text-caption text-muted-foreground tabular-nums">
                      {t("test.weight_column", { weight: (render.lora_weight ?? 0).toFixed(1) })}
                    </span>
                  </div>
                ))
              ) : failed ? (
                <p className="col-span-3 m-[0px] text-200 text-destructive">{t("test.render_failed")}</p>
              ) : (
                rendersByColumn(batch).map((render, index) => {
                  const weight = render.lora_weight ?? null;
                  const verdict = ratingsOf(batch).find((rating) => rating.pathname === render.pathname) ?? null;
                  return (
                    <div key={render.pathname} className="grid content-start gap-1">
                      {/* The image and its rating overlay share a box, so the overlay covers the image only. */}
                      <div className="group/tile relative grid content-start pointer-coarse:gap-1">
                        <div className="overflow-hidden rounded-control bg-muted">
                          <img src={render.url} alt="" className="block aspect-square w-full object-contain" />
                        </div>
                        <RenderRatingControls
                          verdict={verdict}
                          weight={weight?.toFixed(1) ?? String(index + 1)}
                          onRate={(next) => onRate(batch, render.pathname, next, weight)}
                        />
                      </div>
                      <span className="text-caption text-muted-foreground tabular-nums">
                        {weight === null ? null : t("test.weight_column", { weight: weight.toFixed(1) })}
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
