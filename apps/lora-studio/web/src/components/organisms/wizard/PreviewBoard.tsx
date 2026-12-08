import { useState } from "react";
import { SquarePlus } from "lucide-react";

import { Badge } from "@/components/atoms/Badge";
import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { Input } from "@/components/atoms/Input";
import { Select } from "@/components/atoms/Select";
import { Skeleton } from "@/components/atoms/Skeleton";
import { Slider } from "@/components/atoms/Slider";
import { Textarea } from "@/components/atoms/Textarea";
import { Banner } from "@/components/molecules/Banner";
import { Disclosure } from "@/components/molecules/Disclosure";
import { EmptyState } from "@/components/molecules/EmptyState";
import { ErrorState } from "@/components/molecules/ErrorState";
import { Field } from "@/components/molecules/Field";
import { SectionHead } from "@/components/molecules/SectionHead";
import { Tile, TileGrid, tileTone } from "@/components/molecules/Tile";
import { PageHeader } from "@/components/templates/Page";
import { t } from "@/i18n";
import { errorCorrelationId, errorMessage } from "@/lib/error-message";
import { Link, useRouter } from "@/lib/navigation";
import { routes } from "@/lib/routes";
import { createPreview, SAMPLERS } from "@/services/preview";
import type { PreviewBatch } from "@/services/preview";
import type { Family } from "@/services/training";
import { updateWorkflow } from "@/services/workflows";

import {
  estimatePreview,
  formatMinutes,
  hasSucceededRun,
} from "./training-model";
import {
  MAX_TEST_RENDERS,
  SWEEP_WEIGHTS,
  batchErrorMessage,
  composeBatchRenders,
  drawSeed,
  isBatchGenerating,
  isSweepRequest,
  splitBatchResults,
} from "./preview-model";
import { useRuns } from "./use-runs";
import { useTrainingTargets } from "./use-training-targets";
import { usePreviews } from "./use-previews";
import { useUrlState } from "./use-url-state";
import { WizardNav } from "./WizardNav";
import { useWizardLocked } from "./wizard-lock";
import type { WizardShellChildProps } from "./WizardShell";

const RENDER_DEFAULTS: Record<Family, { cfg: number; steps: number; sampler: string }> = {
  sdxl: { cfg: 7.0, steps: 30, sampler: "dpmpp_2m_karras" },
  flux: { cfg: 3.5, steps: 28, sampler: "flowmatch" },
  krea: { cfg: 3.5, steps: 28, sampler: "flowmatch" },
};

/**
 * design/wizard-preview.html. One tab, no sub-stepper — a single "Generate previews"
 * click composes one batch (weight sweep + test grid, ./preview-model.ts) so the
 * pipeline and the LoRA load once (preview-job.js).
 */
export function PreviewBoard({ workflow, applyWorkflow, setSaveState, locked }: WizardShellChildProps) {
  const router = useRouter();
  const { targets } = useTrainingTargets(workflow.id);
  const { runs } = useRuns(workflow.id);
  const { status, batches, error, reload } = usePreviews(workflow.id);
  const [targetId, setTargetId] = useUrlState("target");
  const [advancing, setAdvancing] = useState(false);

  const previewable = targets.filter((target) => hasSucceededRun(runs, target.id));
  const selectedId = targetId && previewable.some((target) => target.id === targetId) ? targetId : (previewable[0]?.id ?? null);
  const selectedTarget = previewable.find((target) => target.id === selectedId) ?? null;

  async function handleNext() {
    setAdvancing(true);
    setSaveState("saving");
    try {
      applyWorkflow(await updateWorkflow(workflow.id, { current_step: "deliver" }));
      router.push(routes.wizardStep(workflow.id, "deliver"));
    } catch {
      setAdvancing(false);
      setSaveState("error");
    }
  }

  return (
    <>
      <PageHeader
        title={t("screen.wizard_preview")}
        headingLevel="h2"
        actions={
          <>
            <WizardNav
              workflowId={workflow.id}
              segment="preview"
              sourceMode={workflow.sourceMode}
              locked={locked}
            >
              <Button asChild>
                <Link href={routes.wizardStep(workflow.id, "targets")}>{t("wizard.back")}</Link>
              </Button>
              <Button variant="primary" onClick={handleNext} disabled={advancing}>
                {t("wizard.next")}
              </Button>
            </WizardNav>
          </>
        }
      />

      {/* Loading shares the success branch: the compose card is usable immediately,
          and the results section below renders its own skeleton while the first
          fetch is in flight — so only a real error pre-empts the board. */}
      {status === "loading" || status === "ready" ? (
        previewable.length === 0 ? (
          <EmptyState
            icon={SquarePlus}
            title={t("preview.no_targets_title")}
            description={t("preview.no_targets_body")}
            action={
              <Button asChild variant="primary">
                <Link href={routes.wizardStep(workflow.id, "targets")}>{t("preview.no_targets_action")}</Link>
              </Button>
            }
          />
        ) : (
          <div className="grid gap-4">
            <TestPromptCard
              workflow={workflow}
              targets={previewable}
              selectedTarget={selectedTarget}
              onSelectTarget={setTargetId}
              onSaveState={setSaveState}
              onQueued={reload}
            />

            {selectedTarget ? (
              <PreviewResults targetId={selectedTarget.id} family={selectedTarget.family} batches={batches} status={status} />
            ) : null}

            <Banner intent="info">
              <p className="m-0">{t("preview.verdict_banner")}</p>
            </Banner>
          </div>
        )
      ) : (
        <ErrorState title={errorMessage(error, "preview.load_error")} correlationId={errorCorrelationId(error)} onRetry={reload} />
      )}

    </>
  );
}

function TestPromptCard({
  workflow,
  targets,
  selectedTarget,
  onSelectTarget,
  onSaveState,
  onQueued,
}: {
  workflow: WizardShellChildProps["workflow"];
  targets: { id: string; family: Family; checkpointDisplay: string | null; checkpointId: string }[];
  selectedTarget: { id: string; family: Family; checkpointDisplay: string | null; checkpointId: string } | null;
  onSelectTarget: (id: string) => void;
  onSaveState: WizardShellChildProps["setSaveState"];
  onQueued: () => void;
}) {
  const lockedStep = useWizardLocked();
  const [prompt, setPrompt] = useState(workflow.triggerWord ?? "");
  const [weight, setWeight] = useState(0.8);
  const [count, setCount] = useState(4);
  const [cfg, setCfg] = useState<number | null>(null);
  const [steps, setSteps] = useState<number | null>(null);
  const [sampler, setSampler] = useState<string | null>(null);
  const [width, setWidth] = useState(1024);
  const [height, setHeight] = useState(1024);
  const [negative, setNegative] = useState("");
  const [seed, setSeed] = useState("");
  const [queueing, setQueueing] = useState(false);
  const [queueError, setQueueError] = useState<unknown>(null);

  if (!selectedTarget) return null;
  const defaults = RENDER_DEFAULTS[selectedTarget.family];
  const effectiveSteps = steps ?? defaults.steps;

  const estimate = estimatePreview(selectedTarget.family, SWEEP_WEIGHTS.length + count, effectiveSteps);

  async function handleGenerate() {
    if (!selectedTarget || !prompt.trim()) return;
    setQueueing(true);
    setQueueError(null);
    onSaveState("saving");
    try {
      const base = {
        prompt: prompt.trim(),
        negative: negative.trim() || undefined,
        cfg: cfg ?? undefined,
        steps: steps ?? undefined,
        sampler: sampler ?? undefined,
        width,
        height,
      };
      const pinnedSeed = seed.trim() ? Number(seed.trim()) : undefined;
      const renders = composeBatchRenders({
        base,
        weight,
        count,
        sweepSeed: pinnedSeed ?? drawSeed(),
        pinnedSeed,
      });
      await createPreview(workflow.id, { target_id: selectedTarget.id, renders });
      onSaveState("saved");
      onQueued();
    } catch (cause) {
      onSaveState("error");
      setQueueError(cause);
    } finally {
      setQueueing(false);
    }
  }

  return (
    <Card className="grid gap-3">
      <SectionHead
        title={t("preview.card_title")}
        trail={
          <span className="flex flex-wrap gap-2">
            {targets.map((target) => (
              <Button
                key={target.id}
                size="sm"
                variant={target.id === selectedTarget.id ? "primary" : "secondary"}
                onClick={() => onSelectTarget(target.id)}
              >
                {target.checkpointDisplay ?? target.checkpointId}
              </Button>
            ))}
          </span>
        }
      />

      <Field label={t("preview.prompt_label")}>
        <Textarea rows={2} value={prompt} onChange={(event) => setPrompt(event.target.value)} />
      </Field>

      <div className="flex flex-wrap gap-3">
        <Field label={t("preview.weight_label")} className="flex-1 basis-(--table-col-lg)">
          <div className="flex items-center gap-2">
            <Slider
              min={0}
              max={1.5}
              step={0.05}
              value={weight}
              onValueChange={setWeight}
              className="flex-1"
              aria-label={t("preview.weight_label")}
            />
            <Input
              size="sm"
              type="number"
              step={0.05}
              min={0}
              max={1.5}
              value={weight}
              onChange={(event) => setWeight(Number(event.target.value))}
              className="w-[calc(var(--spacing-6)*1.25)]"
              aria-label={t("preview.weight_value_label")}
            />
          </div>
        </Field>
        <Field label={t("preview.renders_label")} className="basis-(--table-col-sm)">
          <Input
            size="sm"
            type="number"
            min={1}
            max={MAX_TEST_RENDERS}
            value={count}
            onChange={(event) => setCount(Math.min(MAX_TEST_RENDERS, Math.max(1, Number(event.target.value))))}
          />
        </Field>
      </div>

      <Disclosure forceOpen={lockedStep} summary={t("plan.advanced")}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("preview.cfg_label")}>
            <Input
              size="sm"
              type="number"
              step={0.1}
              value={cfg ?? defaults.cfg}
              onChange={(event) => setCfg(Number(event.target.value))}
            />
          </Field>
          <Field label={t("preview.steps_label")}>
            <Input
              size="sm"
              type="number"
              value={steps ?? defaults.steps}
              onChange={(event) => setSteps(Number(event.target.value))}
            />
          </Field>
          <Field label={t("preview.width_label")}>
            <Input size="sm" type="number" value={width} onChange={(event) => setWidth(Number(event.target.value))} />
          </Field>
          <Field label={t("preview.height_label")}>
            <Input size="sm" type="number" value={height} onChange={(event) => setHeight(Number(event.target.value))} />
          </Field>
        </div>
        <Field label={t("preview.sampler_label")}>
          <Select size="sm" value={sampler ?? defaults.sampler} onChange={(event) => setSampler(event.target.value)}>
            {SAMPLERS[selectedTarget.family].map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("preview.negative_label")} optional>
          <Textarea rows={2} value={negative} onChange={(event) => setNegative(event.target.value)} />
        </Field>
        <Field label={t("preview.seed_label")} help={t("preview.seed_help")} optional>
          <div className="flex items-center gap-2">
            <Input
              size="sm"
              className="flex-1 font-mono"
              value={seed}
              onChange={(event) => setSeed(event.target.value)}
            />
            <Button size="sm" onClick={() => setSeed(String(drawSeed()))}>
              {t("preview.randomize")}
            </Button>
          </div>
        </Field>
      </Disclosure>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
        <span className="font-mono text-caption text-muted-foreground tabular-nums">
          {t("preview.batch_caption", {
            count: SWEEP_WEIGHTS.length + count,
            minutes: formatMinutes(estimate.seconds),
          })}
        </span>
        <Button variant="primary" disabled={queueing || !prompt.trim()} onClick={() => void handleGenerate()}>
          {queueing ? t("preview.generating") : t("preview.generate")}
        </Button>
      </div>

      {queueError ? (
        <ErrorState title={errorMessage(queueError, "preview.generate_error")} correlationId={errorCorrelationId(queueError)} />
      ) : null}
    </Card>
  );
}

function PreviewResults({
  targetId,
  family,
  batches,
  status,
}: {
  targetId: string;
  family: Family;
  batches: PreviewBatch[];
  status: "loading" | "error" | "ready";
}) {
  const targetBatches = batches.filter((batch) => batch.targetId === targetId);

  if (status === "loading") {
    return (
      <Card className="grid gap-3">
        <Skeleton className="h-[calc(var(--spacing-6)*2.5)] w-full" />
      </Card>
    );
  }

  const newest = targetBatches[0] ?? null;
  const newestIsSweep = newest ? isSweepRequest(newest.request.renders) : false;
  const sweep = newest ? splitBatchResults(newest).sweep : null;

  return (
    <>
      {newest && newestIsSweep ? (
        <Card className="grid gap-3">
          <SectionHead
            title={t("preview.sweep_title")}
            trail={t("preview.sweep_trail", { family: family.toUpperCase() })}
          />
          <TileGrid>
            {isBatchGenerating(newest)
              ? SWEEP_WEIGHTS.map((weight, index) => (
                  <Tile
                    key={weight}
                    imageUrl={null}
                    imageAlt=""
                    tone={tileTone(index)}
                    busy
                    meta={<Badge intent="info">{t("preview.status_generating")}</Badge>}
                  />
                ))
              : (sweep ?? []).map((render, index) => (
                  <Tile
                    key={render.pathname}
                    imageUrl={render.url}
                    imageAlt={t("preview.sweep_weight_caption", { weight: SWEEP_WEIGHTS[index] })}
                    tone={tileTone(index)}
                    meta={t("preview.sweep_weight_caption", { weight: SWEEP_WEIGHTS[index] })}
                  />
                ))}
          </TileGrid>
        </Card>
      ) : null}

      {targetBatches.length === 0 ? (
        <EmptyState title={t("preview.renders_empty_title")} description={t("preview.renders_empty_body")} />
      ) : (
        targetBatches.map((batch, batchIndex) => (
          <Card key={batch.id} className="grid gap-3">
            <SectionHead
              title={t("preview.renders_title")}
              trail={t("preview.batch_trail", {
                number: targetBatches.length - batchIndex,
                family: family.toUpperCase(),
                weight: batch.request.renders.at(-1)?.lora_weight ?? "—",
                job: batch.jobId ? batch.jobId.slice(0, 8) : "—",
              })}
            />
            {batchErrorMessage(batch) ? (
              <ErrorState title={batchErrorMessage(batch) ?? t("preview.batch_failed")} />
            ) : (
              <TileGrid>
                {isBatchGenerating(batch)
                  ? batch.request.renders.map((_, index) => (
                      <Tile
                        key={index}
                        imageUrl={null}
                        imageAlt=""
                        tone={tileTone(index)}
                        busy
                        meta={<Badge intent="info">{t("preview.status_generating")}</Badge>}
                      />
                    ))
                  : (batch.results?.renders ?? []).map((render, index) => (
                      <Tile
                        key={render.pathname}
                        imageUrl={render.url}
                        imageAlt={t("preview.render_alt", { index: index + 1 })}
                        tone={tileTone(index)}
                        placeholder={String(index + 1).padStart(2, "0")}
                      />
                    ))}
              </TileGrid>
            )}
          </Card>
        ))
      )}
    </>
  );
}
