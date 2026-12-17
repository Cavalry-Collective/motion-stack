import { useRef, useState } from "react";

import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { ActionError } from "@/components/molecules/ActionError";
import { t } from "@/i18n";
import type { PreviewBatch, RenderRating } from "@/services/preview";
import type { TrainingTarget } from "@/services/training";

import { CARD_HEADING, CARD_INTRO } from "./card-text";
import { checkpointEpochs, matrixRows, ratedDownPrompts, renderAt, trainingTestOf } from "./train-results-model";
import type { Choice, LoraVersion } from "./train-results-model";

/** How many prompts the comparison shows when none was rated down. */
const FALLBACK_PROMPTS = 2;

/**
 * "Is Version 2 better?": the newest version beside the one before it, on the prompts the
 * creator rated down there, same scene and seed for both, so the one change is all that
 * differs. The creator publishes the new one or keeps the old.
 */
export function VersionCompare({
  versions,
  batches,
  target,
  weight,
  ratingsOf,
  onPublishNew,
  onKeepOld,
}: {
  /** Finished versions, newest first; at least two. */
  versions: readonly LoraVersion[];
  batches: readonly PreviewBatch[];
  target: Pick<TrainingTarget, "shippedRunId" | "shippedEpoch">;
  weight: number;
  ratingsOf: (batch: PreviewBatch) => RenderRating[];
  onPublishNew: (version: LoraVersion, epoch: number) => Promise<void>;
  onKeepOld: (version: LoraVersion, epoch: number) => Promise<void>;
}) {
  const [busy, setBusy] = useState<"new" | "old" | null>(null);
  const [error, setError] = useState<{ cause: unknown; retry: () => void } | null>(null);
  const shippingLine = useRef<HTMLParagraphElement>(null);
  const [newer, older] = versions;
  if (!newer || !older) return null;
  const newTest = trainingTestOf(batches, newer.runId);
  const oldTest = trainingTestOf(batches, older.runId);
  const pickOf = (version: LoraVersion, test: PreviewBatch | null): Choice => ({
    epoch: (target.shippedRunId === version.runId ? target.shippedEpoch : null) ?? checkpointEpochs(test).at(-1) ?? 0,
    weight,
  });
  const newPick = pickOf(newer, newTest);
  const oldPick = pickOf(older, oldTest);
  const down = oldTest ? ratedDownPrompts(oldTest, ratingsOf(oldTest)) : [];
  const prompts = down.length > 0 ? down : matrixRows(oldTest, oldPick.epoch).slice(0, FALLBACK_PROMPTS).map((row) => row.prompt);
  const wordsOf = (prompt: string) => matrixRows(oldTest, oldPick.epoch).find((row) => row.prompt === prompt)?.words ?? prompt;
  const shipping = target.shippedRunId ?? newer.runId;

  async function choose(which: "new" | "old") {
    setBusy(which);
    setError(null);
    try {
      if (which === "new") await onPublishNew(newer!, newPick.epoch);
      else {
        await onKeepOld(older!, oldPick.epoch);
        // Keep turns itself off once the old version ships, so focus moves to the line that says so.
        shippingLine.current?.focus();
      }
    } catch (cause) {
      setError({ cause, retry: () => void choose(which) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <div className="grid gap-1">
        <h2 className={CARD_HEADING}>{t("compare.title", { version: newer.runNumber })}</h2>
        <p className={CARD_INTRO}>
          {down.length > 0 ? t("compare.explain") : t("compare.explain_unrated", { version: older.runNumber })}
        </p>
      </div>
      <div
        role="table"
        aria-label={t("compare.title", { version: newer.runNumber })}
        className="grid grid-cols-2 gap-x-2 gap-y-3 sm:grid-cols-[minmax(140px,180px)_repeat(2,minmax(0,190px))] sm:gap-x-3"
      >
        <div role="row" className="contents">
          <span role="columnheader" className="max-sm:hidden" />
          <span role="columnheader" className="text-200 font-semibold">
            {t("compare.version", { version: older.runNumber })}
          </span>
          <span role="columnheader" className="text-200 font-semibold">
            {t("compare.version", { version: newer.runNumber })}
          </span>
        </div>
        {prompts.map((prompt) => {
          const words = wordsOf(prompt);
          return (
            <div key={prompt} role="row" className="contents">
              <span role="rowheader" className="col-span-2 text-200 font-medium [overflow-wrap:anywhere] sm:col-span-1 sm:font-normal">
                {words}
              </span>
              {[
                { test: oldTest, at: oldPick, version: older },
                { test: newTest, at: newPick, version: newer },
              ].map(({ test, at, version }) => {
                const render = test ? renderAt(test, prompt, at) : null;
                return (
                  <div key={version.runId} role="cell" className="min-w-[0px]">
                    {render ? (
                      <img
                        src={render.url}
                        alt={t("compare.render_alt", { version: version.runNumber, prompt: words })}
                        className="block aspect-square w-full max-w-[190px] rounded-control bg-muted object-cover"
                      />
                    ) : (
                      <span className="block aspect-square w-full max-w-[190px] rounded-control bg-muted" />
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      <p ref={shippingLine} tabIndex={-1} className="m-[0px] text-caption text-muted-foreground" aria-live="polite">
        {t("compare.shipping", { version: shipping === older.runId ? older.runNumber : newer.runNumber })}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          variant={shipping === newer.runId ? "secondary" : "primary"}
          className="max-sm:flex-1"
          busy={busy === "new"}
          disabled={busy !== null}
          onClick={() => void choose("new")}
        >
          {t("compare.publish_new", { version: newer.runNumber })}
        </Button>
        <Button className="max-sm:flex-1" busy={busy === "old"} disabled={busy !== null || shipping === older.runId} onClick={() => void choose("old")}>
          {t("compare.keep_old", { version: older.runNumber })}
        </Button>
      </div>
      {error ? <ActionError error={error.cause} fallbackKey="review_stage.ship_error" onRetry={error.retry} /> : null}
    </Card>
  );
}
