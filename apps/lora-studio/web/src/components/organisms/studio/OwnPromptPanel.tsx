import { useRef, useState } from "react";

import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { ErrorText } from "@/components/atoms/ErrorText";
import { Label } from "@/components/atoms/Label";
import { Skeleton } from "@/components/atoms/Skeleton";
import { Textarea } from "@/components/atoms/Textarea";
import { ActionError } from "@/components/molecules/ActionError";
import { t } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { useConnections } from "@/lib/use-connections";
import { createPreview, suggestPrompt } from "@/services/preview";
import type { PreviewBatch } from "@/services/preview";
import type { Family, TrainingTarget } from "@/services/training";
import { useJobsInFlight } from "@/store/jobs";

import { SWEEP_WEIGHTS, batchErrorMessage, composeSweepRenders, drawSeed, isBatchGenerating } from "../wizard/preview-model";
import { ConnectAction } from "./ConnectAction";
import { PromptBox } from "./PromptBox";

/** The sampler settings each family renders well with. */
const RENDER_DEFAULTS: Record<Family, { cfg: number; steps: number; sampler: string }> = {
  sdxl: { cfg: 7.0, steps: 30, sampler: "dpmpp_2m_karras" },
  flux: { cfg: 3.5, steps: 28, sampler: "flowmatch" },
  krea: { cfg: 3.5, steps: 28, sampler: "flowmatch" },
};

const RENDER_SIZE = 1024;

/**
 * "Try your own prompt": the creator describes a scene in their own words, or starts from
 * a picture, and Render writes the model's prompt and renders it at weights 0.6, 0.8 and
 * 1.0 on one seed, with the checkpoint that ships. The renders show beside the box, or
 * under it on a phone.
 */
export function OwnPromptPanel({
  workflowId,
  triggerWord,
  target,
  batches,
  onRendered,
}: {
  workflowId: string;
  triggerWord: string | null;
  target: Pick<TrainingTarget, "id" | "family">;
  batches: PreviewBatch[];
  onRendered: () => void;
}) {
  const connections = useConnections();
  const { reload: reloadJobs } = useJobsInFlight();
  const box = useRef<HTMLTextAreaElement>(null);
  const [description, setDescription] = useState("");
  const [prompt, setPrompt] = useState("");
  const [ownPrompt, setOwnPrompt] = useState(false);
  const [promptOpen, setPromptOpen] = useState(false);
  const [empty, setEmpty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ cause: unknown; fallback: MessageKey } | null>(null);
  const newest = batches.find((batch) => batch.targetId === target.id && batch.request.source !== "training") ?? null;
  const sendsOwnPrompt = ownPrompt && prompt.trim() !== "";

  async function render() {
    const words = description.trim();
    if (!words && !sendsOwnPrompt) {
      setEmpty(true);
      box.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      let modelPrompt = prompt.trim();
      if (!sendsOwnPrompt) {
        modelPrompt = await suggestPrompt(workflowId, { description: words });
        setPrompt(modelPrompt);
      }
      await createPreview(workflowId, {
        target_id: target.id,
        renders: composeSweepRenders({ prompt: modelPrompt, ...RENDER_DEFAULTS[target.family], width: RENDER_SIZE, height: RENDER_SIZE }, drawSeed()),
        ...(words && !sendsOwnPrompt ? { description: words } : {}),
      });
      onRendered();
      // So the header's jobs menu lists the new render now, not at its next poll.
      reloadJobs();
    } catch (cause) {
      setError({ cause, fallback: "test.render_error" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <div className="grid gap-1">
        <h2 className="m-[0px] text-400 font-semibold">{t("own.title")}</h2>
        <p className="m-[0px] text-200 text-muted-foreground">{t("own.explain")}</p>
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-[minmax(260px,1fr)_minmax(0,2fr)]">
        <div className="grid content-start gap-2">
          <PromptBox
            workflowId={workflowId}
            triggerWord={triggerWord}
            label={t("own.label")}
            value={description}
            placeholder={t("own.placeholder")}
            disabled={busy}
            textareaRef={box}
            onChange={(value) => {
              setDescription(value);
              setOwnPrompt(false);
              if (value.trim()) setEmpty(false);
            }}
            onSubmit={() => void render()}
          />
          {empty ? <ErrorText>{t("own.empty")}</ErrorText> : null}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            {connections.runpod ? (
              <Button className="max-sm:w-full" busy={busy} onClick={() => void render()}>
                {t("test.render")}
              </Button>
            ) : (
              <ConnectAction service="runpod" />
            )}
            <Button
              size="inline"
              variant="link"
              className="max-sm:min-h-(--touch-target-min)"
              aria-expanded={promptOpen}
              onClick={() => setPromptOpen((open) => !open)}
            >
              {t(promptOpen ? "test.prompt_hide" : "test.prompt_show")}
            </Button>
          </div>
          {error ? <ActionError error={error.cause} fallbackKey={error.fallback} onRetry={() => void render()} /> : null}
          {promptOpen ? (
            <div className="grid gap-1">
              <Label htmlFor="own-prompt">{t(target.family === "sdxl" ? "own.prompt_tags" : "own.prompt_prose")}</Label>
              <Textarea
                id="own-prompt"
                rows={3}
                value={prompt}
                onChange={(event) => {
                  setPrompt(event.target.value);
                  setOwnPrompt(true);
                  setEmpty(false);
                }}
              />
              <p className="m-[0px] text-caption text-muted-foreground">{t(sendsOwnPrompt ? "test.prompt_own" : "test.prompt_written")}</p>
            </div>
          ) : null}
        </div>
        <OwnRenders batch={newest} />
      </div>
    </Card>
  );
}

function OwnRenders({ batch }: { batch: PreviewBatch | null }) {
  if (!batch) {
    return (
      <div className="grid min-h-[200px] place-items-center rounded-2 bg-muted p-3 text-center text-200 text-muted-foreground">
        {t("own.placeholder_results")}
      </div>
    );
  }
  const generating = isBatchGenerating(batch);
  const failed = !generating && batchErrorMessage(batch);
  const results = batch.results?.renders ?? [];
  return (
    <div className="grid content-start gap-2" aria-live="polite">
      <p className="m-[0px] text-200 [overflow-wrap:anywhere]">{batch.request.description ?? batch.request.renders[0]?.prompt}</p>
      {failed ? (
        <p className="m-[0px] text-200 text-destructive">{t("test.render_failed")}</p>
      ) : (
        <div className="grid max-w-[600px] grid-cols-3 gap-2">
          {SWEEP_WEIGHTS.map((weight) => {
            const render = results.find((each) => each.lora_weight === weight);
            return (
              <div key={weight} className="grid min-w-[0px] content-start gap-1">
                {generating || !render ? (
                  <Skeleton className="aspect-square w-full rounded-control" />
                ) : (
                  <img src={render.url} alt="" className="block aspect-square w-full rounded-control bg-muted object-cover" />
                )}
                <span className="text-caption text-muted-foreground tabular-nums">{t("test.weight_column", { weight: weight.toFixed(1) })}</span>
              </div>
            );
          })}
        </div>
      )}
      {generating ? <span className="text-caption text-muted-foreground">{t("test.rendering")}</span> : null}
    </div>
  );
}
