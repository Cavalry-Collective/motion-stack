import { Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { CSSProperties, RefObject } from "react";

import { Badge } from "@/components/atoms/Badge";
import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { Chip } from "@/components/atoms/Chip";
import { Input } from "@/components/atoms/Input";
import { Label } from "@/components/atoms/Label";
import { Select } from "@/components/atoms/Select";
import { Slider } from "@/components/atoms/Slider";
import { Textarea } from "@/components/atoms/Textarea";
import { ActionError } from "@/components/molecules/ActionError";
import { useConfirm } from "@/components/molecules/ConfirmDialog";
import { Dropzone } from "@/components/molecules/Dropzone";
import { Disclosure } from "@/components/molecules/Disclosure";
import { ErrorState } from "@/components/molecules/ErrorState";
import { Field } from "@/components/molecules/Field";
import { SectionHead } from "@/components/molecules/SectionHead";
import { SkeletonTiles } from "@/components/molecules/SkeletonGroup";
import { Tile, TileGrid, tileTone } from "@/components/molecules/Tile";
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
  deletePreviewRender,
  suggestPrompt,
} from "@/services/preview";
import type { PreviewBatch } from "@/services/preview";
import type { Family, TrainingTarget } from "@/services/training";
import { useJobsInFlight } from "@/store/jobs";

/** What the Test section needs of a target; Train passes its target, Publish its deliverable. */
export type TestTarget = Pick<
  TrainingTarget,
  "id" | "family" | "checkpointId" | "checkpointDisplay"
>;

import {
  batchErrorMessage,
  composeTestRenders,
  isBatchGenerating,
} from "../wizard/preview-model";
import { estimatePreview, formatMinutes } from "../wizard/training-model";
import { usePreviews } from "../wizard/use-previews";
import { readReferenceImage } from "./reference-image";
import type { ReferenceImage } from "./reference-image";
import { workerActivity } from "./worker-activity";
import { WorkerActivityLine } from "./WorkerActivityLine";

const RENDER_DEFAULTS: Record<
  Family,
  { cfg: number; steps: number; sampler: string }
> = {
  sdxl: { cfg: 7.0, steps: 30, sampler: "dpmpp_2m_karras" },
  flux: { cfg: 3.5, steps: 28, sampler: "flowmatch" },
  krea: { cfg: 3.5, steps: 28, sampler: "flowmatch" },
};

/** Sent to the model in English whatever the screen's language: they are prompt material. */
const IDEAS: { idea: string; label: MessageKey }[] = [
  { idea: "Portrait", label: "test.idea_portrait" },
  { idea: "Full body", label: "test.idea_full_body" },
  { idea: "Outdoors", label: "test.idea_outdoors" },
  { idea: "Night", label: "test.idea_night" },
  { idea: "Different outfit", label: "test.idea_outfit" },
  { idea: "Action pose", label: "test.idea_action" },
];

const RENDER_COUNTS = [4, 8] as const;
/** How often a waiting render's clock ticks. */
const ACTIVITY_CLOCK_MS = 1000;
const SIZES = ["1024x1024", "896x1152", "1152x896"] as const;
/** How many recent renders the panel keeps on screen. */
const SHOWN_RENDERS = 24;

/**
 * Test your LoRA (design/studio-redesign.html `testCard`, FR-019, FR-020): the one Test
 * section Train and Publish share. A prompt in the family's style with suggestions and
 * one-click ideas, the weight and the render count up front, sampler settings behind
 * Advanced, and the newest renders labelled with their seed and weight.
 */
export function TestPanel({
  workflowId,
  triggerWord,
  target,
}: {
  workflowId: string;
  triggerWord: string | null;
  target: TestTarget;
}) {
  const { status, batches, error: loadError, reload } = usePreviews(workflowId);
  const { reload: reloadJobs } = useJobsInFlight();
  const renderButton = useRef<HTMLButtonElement>(null);
  const tags = target.family === "sdxl";
  const defaults = RENDER_DEFAULTS[target.family];
  const [prompt, setPrompt] = useState(triggerWord ?? "");
  const [description, setDescription] = useState("");
  const [reference, setReference] = useState<ReferenceImage | null>(null);
  const [weight, setWeight] = useState(0.8);
  const [count, setCount] = useState<number>(RENDER_COUNTS[0]);
  const [steps, setSteps] = useState(defaults.steps);
  const [cfg, setCfg] = useState(defaults.cfg);
  const [sampler, setSampler] = useState(defaults.sampler);
  const [seed, setSeed] = useState("");
  const [size, setSize] = useState<string>(SIZES[0]);
  const [negative, setNegative] = useState("");
  // Which control started the work in flight, so only that control spins.
  const [busy, setBusy] = useState<
    "writing" | "suggesting" | "idea" | "rendering" | null
  >(null);
  // Which action failed decides where its message sits: under the prompt for Suggest
  // and the ideas, beside Render for a render.
  const [error, setError] = useState<{
    cause: unknown;
    fallback: MessageKey;
    retry: () => void;
    at: "suggest" | "render";
  } | null>(null);

  const estimate = estimatePreview(target.family, count, steps);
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
  // Once the renders load, start from the prompt the newest one used, so a refresh keeps
  // the prompt behind the images on screen. Batches arrive newest first.
  const [promptRestored, setPromptRestored] = useState(false);
  if (!promptRestored && status === "ready") {
    setPromptRestored(true);
    const lastPrompt = targetBatches[0]?.request.renders[0]?.prompt;
    if (lastPrompt) setPrompt(lastPrompt);
  }

  const canWritePrompt =
    busy === null && (description.trim() !== "" || reference !== null);

  function writePrompt() {
    void suggest("writing", {
      description: description.trim() || undefined,
      reference_image: reference
        ? { data: reference.data, content_type: reference.contentType }
        : undefined,
    });
  }

  async function chooseReference(files: FileList) {
    const file = files[0];
    if (!file) return;
    setError(null);
    try {
      setReference(await readReferenceImage(file));
    } catch (cause) {
      setError({
        cause,
        fallback: "test.reference_error",
        retry: () => void chooseReference(files),
        at: "suggest",
      });
    }
  }

  async function suggest(
    from: "writing" | "suggesting" | "idea",
    input: Parameters<typeof suggestPrompt>[1] = {},
  ) {
    setBusy(from);
    setError(null);
    try {
      setPrompt(await suggestPrompt(workflowId, input));
    } catch (cause) {
      setError({
        cause,
        fallback: "test.suggest_error",
        retry: () => void suggest(from, input),
        at: "suggest",
      });
    } finally {
      setBusy(null);
    }
  }

  async function render() {
    setBusy("rendering");
    setError(null);
    const [width, height] = size.split("x").map(Number);
    try {
      await createPreview(workflowId, {
        target_id: target.id,
        renders: composeTestRenders(
          {
            prompt: prompt.trim(),
            negative: negative.trim() || undefined,
            cfg,
            steps,
            sampler,
            width,
            height,
          },
          weight,
          count,
          seed.trim() ? Number(seed.trim()) : undefined,
        ),
      });
      reload();
      // So the header's jobs menu lists the new render now, not at its next poll.
      reloadJobs();
    } catch (cause) {
      setError({
        cause,
        fallback: "test.render_error",
        retry: () => void render(),
        at: "render",
      });
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <SectionHead
        as="h2"
        title={t("test.title")}
        trail={<Badge>{target.checkpointDisplay ?? target.checkpointId}</Badge>}
      />

      <div className="grid grid-cols-[minmax(0,1fr)] gap-1">
        <Label htmlFor="test-description">{t("test.describe_label")}</Label>
        {/* A phone stacks the box over its button, so the box gets the card's full width. */}
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
          <Textarea
            id="test-description"
            rows={2}
            value={description}
            placeholder={t("test.describe_placeholder")}
            className="max-sm:min-h-[calc(var(--control-height)*2)] sm:flex-1"
            onChange={(event) => setDescription(event.target.value)}
            onKeyDown={(event) => {
              // ⌘/Ctrl+Enter writes the prompt; a plain Enter stays a new line.
              if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey))
                return;
              event.preventDefault();
              if (canWritePrompt)
                void suggest("writing", { description: description.trim() });
            }}
          />
          <Button
            busy={busy === "writing"}
            disabled={!canWritePrompt && busy !== "writing"}
            onClick={writePrompt}
          >
            {t("test.write_prompt")}
          </Button>
        </div>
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
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-1">
        <div className="flex items-baseline justify-between gap-2">
          <Label htmlFor="test-prompt">{t("test.prompt")}</Label>
          <span className="font-mono text-caption text-muted-foreground">
            {tags ? t("test.style_tags") : t("test.style_prose")}
          </span>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
          <Textarea
            id="test-prompt"
            rows={4}
            value={prompt}
            className={cn("sm:flex-1", tags && "font-mono")}
            onChange={(event) => setPrompt(event.target.value)}
          />
          <Button
            busy={busy === "suggesting"}
            disabled={busy !== null && busy !== "suggesting"}
            onClick={() => void suggest("suggesting")}
          >
            {t("test.suggest")}
          </Button>
        </div>
        <div
          role="group"
          aria-label={t("test.ideas")}
          className="flex flex-wrap gap-1 pt-1"
        >
          {IDEAS.map(({ idea, label }) => (
            <Chip
              key={idea}
              disabled={busy !== null}
              onClick={() => void suggest("idea", { idea })}
            >
              {t(label)}
            </Chip>
          ))}
        </div>
        {error?.at === "suggest" ? (
          <ActionError
            error={error.cause}
            fallbackKey={error.fallback}
            onRetry={error.retry}
          />
        ) : null}
      </div>

      <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="grid gap-1">
          <div className="flex items-baseline justify-between">
            <Label id="test-weight">{t("test.weight")}</Label>
            <span className="text-caption text-muted-foreground tabular-nums">
              {weight.toFixed(2)}
            </span>
          </div>
          <Slider
            min={0}
            max={1.2}
            step={0.05}
            value={weight}
            onValueChange={setWeight}
            aria-labelledby="test-weight"
          />
        </div>
        <Field label={t("test.renders")}>
          <Select
            value={String(count)}
            onChange={(event) => setCount(Number(event.target.value))}
          >
            {RENDER_COUNTS.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </Select>
        </Field>
      </div>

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

      <div className="flex flex-wrap items-center gap-2">
        {/* Secondary: the stage's one primary action is in its header (FR-030). */}
        <Button
          ref={renderButton}
          busy={busy === "rendering"}
          disabled={(busy !== null && busy !== "rendering") || !prompt.trim()}
          onClick={() => void render()}
        >
          {t("test.render", {
            count,
            time: formatMinutes(estimate.seconds),
          })}
        </Button>
        {error?.at === "render" ? (
          <ActionError
            error={error.cause}
            fallbackKey={error.fallback}
            onRetry={error.retry}
          />
        ) : null}
      </div>

      {status === "loading" ? (
        <SkeletonTiles count={4} />
      ) : status === "error" ? (
        <ErrorState
          title={errorMessage(loadError, "test.load_error")}
          correlationId={errorCorrelationId(loadError)}
          onRetry={reload}
        />
      ) : shownBatches.length === 0 ? (
        <p className="m-0 text-200 text-muted-foreground">{t("test.empty")}</p>
      ) : (
        <RenderGrid workflowId={workflowId} batches={shownBatches} onDeleted={reload} fallbackFocus={renderButton} />
      )}
    </Card>
  );
}

type RenderTile = {
  key: string;
  /** Set on a finished render only; it names the render to the delete route. */
  pathname: string | null;
  url: string | null;
  seed: number | string | null;
  weight: number | null;
  failed: boolean;
};

/**
 * Where an unfinished render batch is: waiting for a GPU, starting, loading the model or
 * rendering. The worker's phase comes from the jobs list the top bar polls. It sits in
 * the batch's heading, where the image count goes once done, so nothing moves then.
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
  return (
    <WorkerActivityLine
      activity={activity}
      working={t("test.rendering_progress")}
    />
  );
}

/** The prompts a batch ran with. The Test panel sends one per batch; an older batch may carry several. */
function batchPrompts(batch: PreviewBatch): string[] {
  const prompts = batch.request.renders.map((render) => render.prompt?.trim()).filter(Boolean) as string[];
  return [...new Set(prompts)];
}

function tilesOf(batch: PreviewBatch): RenderTile[] {
  if (isBatchGenerating(batch)) {
    return batch.request.renders.map((render, index) => ({
      key: `${batch.id}-${index}`,
      pathname: null,
      url: null,
      seed: render.seed ?? null,
      weight: render.lora_weight ?? null,
      failed: false,
    }));
  }
  if (batchErrorMessage(batch)) {
    return [
      {
        key: `${batch.id}-failed`,
        pathname: null,
        url: null,
        seed: null,
        weight: null,
        failed: true,
      },
    ];
  }
  return (batch.results?.renders ?? []).map((render) => ({
    key: render.pathname,
    pathname: render.pathname,
    url: render.url,
    seed: render.seed ?? null,
    weight: render.lora_weight ?? null,
    failed: false,
  }));
}

/**
 * The newest renders first, grouped by the batch that made them, each labelled with the
 * seed and weight it ran at. A finished render and a settled batch can be deleted.
 *
 * A delete removes the control that was pressed, so focus moves to the nearest delete
 * control left: the next image in the batch, else the previous one, else the next
 * batch's Delete batch, else `fallbackFocus`.
 */
function RenderGrid({
  workflowId,
  batches,
  onDeleted,
  fallbackFocus,
}: {
  workflowId: string;
  batches: PreviewBatch[];
  onDeleted: () => void;
  fallbackFocus: RefObject<HTMLButtonElement | null>;
}) {
  const { confirm } = useConfirm();
  // Hidden as soon as the delete succeeds, so the tile does not wait for the reload.
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const gridRef = useRef<HTMLDivElement>(null);
  // The delete control to focus once a delete lands; null means `fallbackFocus`.
  const focusAfterDelete = useRef<string | null | undefined>(undefined);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [failure, setFailure] = useState<{
    key: string;
    cause: unknown;
    fallback: MessageKey;
    retry: () => void;
  } | null>(null);

  const groups: { batch: PreviewBatch; tiles: RenderTile[]; offset: number }[] = [];
  let shown = 0;
  for (const batch of batches) {
    if (shown >= SHOWN_RENDERS) break;
    if (removed.has(batch.id)) continue;
    const tiles = tilesOf(batch)
      .filter((tile) => !removed.has(tile.key))
      .slice(0, SHOWN_RENDERS - shown);
    if (tiles.length === 0) continue;
    groups.push({ batch, tiles, offset: shown });
    shown += tiles.length;
  }

  // Seconds are shown only where two batches on screen would otherwise read the same.
  const batchesPerMinute = new Map<string, number>();
  for (const { batch } of groups) {
    const minute = formatDateTime(batch.createdAt);
    batchesPerMinute.set(minute, (batchesPerMinute.get(minute) ?? 0) + 1);
  }
  const dateOf = (batch: PreviewBatch) =>
    formatDateTime(batch.createdAt, { seconds: (batchesPerMinute.get(formatDateTime(batch.createdAt)) ?? 0) > 1 });
  // Every image the batch still holds, shown or not, since the delete removes them all.
  const imagesIn = (batch: PreviewBatch) =>
    tilesOf(batch).filter((tile) => tile.pathname && !removed.has(tile.key)).length;

  const nextBatchDelete = (groupIndex: number) =>
    groups.slice(groupIndex + 1).find(({ batch }) => !isBatchGenerating(batch))?.batch.id ?? null;

  function successorOfRender(pathname: string): string | null {
    const groupIndex = groups.findIndex(({ tiles }) => tiles.some((tile) => tile.pathname === pathname));
    const deletable = groups[groupIndex].tiles.flatMap((tile) => (tile.pathname ? [tile.pathname] : []));
    const position = deletable.indexOf(pathname);
    return deletable[position + 1] ?? deletable[position - 1] ?? nextBatchDelete(groupIndex);
  }

  // Runs after the removed control has left the page. Focus moves only if it went with
  // the control, so a click elsewhere while the request ran is left alone.
  useEffect(() => {
    const key = focusAfterDelete.current;
    if (key === undefined) return;
    focusAfterDelete.current = undefined;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    const successor = Array.from(gridRef.current?.querySelectorAll<HTMLElement>("[data-delete-key]") ?? []).find(
      (control) => control.dataset.deleteKey === key,
    );
    (successor ?? fallbackFocus.current)?.focus();
  }, [removed, fallbackFocus]);

  async function runDelete(
    key: string,
    fallback: MessageKey,
    request: () => Promise<void>,
    successor: string | null,
  ) {
    setDeleting(key);
    setFailure(null);
    try {
      await request();
      focusAfterDelete.current = successor;
      // The rows below close the gap rather than jump into it.
      runViewTransition(() => setRemoved((current) => new Set(current).add(key)));
      onDeleted();
    } catch (cause) {
      setFailure({ key, cause, fallback, retry: () => void runDelete(key, fallback, request, successor) });
    } finally {
      setDeleting(null);
    }
  }

  async function deleteBatch(batch: PreviewBatch) {
    const date = dateOf(batch);
    const count = imagesIn(batch);
    const confirmed = await confirm({
      title: count > 0 ? tCount("test.delete_batch_confirm", count, { date }) : t("test.delete_failed_batch_confirm", { date }),
      body: t(count > 0 ? "test.delete_batch_body" : "test.delete_render_body"),
      confirmLabel: t("test.delete_batch"),
    });
    if (!confirmed) return;
    await runDelete(batch.id, "test.delete_batch_error", () =>
      deletePreviewBatch(workflowId, batch.id),
      nextBatchDelete(groups.findIndex((group) => group.batch.id === batch.id)),
    );
  }

  async function deleteRender(batch: PreviewBatch, pathname: string) {
    const confirmed = await confirm({
      title: t("test.delete_render_confirm"),
      body: t("test.delete_render_body"),
      confirmLabel: t("test.delete_render_action"),
    });
    if (!confirmed) return;
    await runDelete(pathname, "test.delete_render_error", () =>
      deletePreviewRender(workflowId, batch.id, pathname),
      successorOfRender(pathname),
    );
  }

  const errorFor = (key: string) =>
    failure?.key === key ? (
      <ActionError error={failure.cause} fallbackKey={failure.fallback} onRetry={failure.retry} />
    ) : null;

  return (
    <div ref={gridRef} className="grid grid-cols-[minmax(0,1fr)] gap-4">
      {groups.map(({ batch, tiles, offset }) => {
        const date = dateOf(batch);
        const count = imagesIn(batch);
        return (
          <div
            key={batch.id}
            role="group"
            aria-label={t("test.batch_group", { date })}
            data-render-batch=""
            style={{ "--render-batch-name": `batch-${batch.id}` } as CSSProperties}
            className="grid grid-cols-[minmax(0,1fr)] gap-2"
          >
            {/* Held at the Delete button's height, so its arrival does not grow the row. */}
            <div className="flex min-h-(--control-height-sm) flex-wrap items-center justify-between gap-2">
              <span aria-live="polite" className="text-caption text-muted-foreground tabular-nums">
                {count > 0 ? (
                  tCount("test.batch_heading", count, { date })
                ) : isBatchGenerating(batch) ? (
                  <>
                    {`${date} · `}
                    <BatchActivity batch={batch} />
                  </>
                ) : (
                  date
                )}
              </span>
              {isBatchGenerating(batch) ? null : (
                <Button
                  variant="danger"
                  size="sm"
                  data-delete-key={batch.id}
                  aria-label={t("test.delete_batch_named", { date })}
                  busy={deleting === batch.id}
                  disabled={deleting !== null && deleting !== batch.id}
                  onClick={() => void deleteBatch(batch)}
                >
                  {t("test.delete_batch")}
                </Button>
              )}
            </div>
            {batchPrompts(batch).map((batchPrompt) => (
              <p
                key={batchPrompt}
                className="m-[0px] whitespace-pre-wrap text-caption text-muted-foreground [overflow-wrap:anywhere]"
              >
                {batchPrompt}
              </p>
            ))}
            {errorFor(batch.id)}
            <TileGrid>
              {tiles.map((tile, position) => {
                const index = offset + position;
                const pathname = tile.pathname;
                return (
                  <Tile
                    key={tile.key}
                    imageUrl={tile.url}
                    imageAlt={t("test.render_alt", { index: index + 1 })}
                    tone={tileTone(index)}
                    fit="contain"
                    busy={!tile.url && !tile.failed}
                    statusOverlay={
                      tile.failed ? (
                        <span className="font-medium text-destructive">
                          {t("test.render_failed")}
                        </span>
                      ) : null
                    }
                    overlay={
                      pathname ? (
                        <Button
                          size="sm"
                          data-delete-key={pathname}
                          aria-label={t("test.delete_render", {
                            index: index + 1,
                            seed: tile.seed ?? "—",
                          })}
                          busy={deleting === pathname}
                          disabled={deleting !== null && deleting !== pathname}
                          onClick={() => void deleteRender(batch, pathname)}
                          className={cn(
                            "w-(--control-height-sm) px-[0px]",
                            // Shown on hover or focus with a mouse; a touch screen has no hover, so it stays.
                            "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100 aria-busy:opacity-100",
                            failure?.key === pathname && "opacity-100",
                          )}
                        >
                          <Trash2 className="size-(--icon-size-sm)" aria-hidden />
                        </Button>
                      ) : null
                    }
                    meta={
                      tile.seed !== null || tile.weight !== null ? (
                        <span className="flex w-full justify-between gap-2 font-mono tabular-nums">
                          {/* A random seed is known only once the render is done. */}
                          {tile.seed === null
                            ? t("test.render_label_weight", { weight: tile.weight?.toFixed(2) ?? "—" })
                            : t("test.render_label", {
                                seed: tile.seed,
                                weight: tile.weight?.toFixed(2) ?? "—",
                              })}
                        </span>
                      ) : null
                    }
                    below={pathname ? errorFor(pathname) : null}
                  />
                );
              })}
            </TileGrid>
          </div>
        );
      })}
    </div>
  );
}
