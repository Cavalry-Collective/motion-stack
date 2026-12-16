import { useEffect, useRef, useState } from "react";

import { rateRender } from "@/services/preview";
import type { PreviewBatch, RenderRating } from "@/services/preview";
import type { Run, TrainingTarget } from "@/services/training";
import type { WorkflowDetail } from "@/services/workflows";

import { usePreviews } from "../wizard/use-previews";
import { autoPick, checkpointEpochs, checkpointLikeness, matrixRows, trainingTestOf, unratedCount, versionsOf } from "./train-results-model";
import type { CheckpointLikeness, Choice, LoraVersion, MatrixRow } from "./train-results-model";

export type Verdict = Pick<RenderRating, "rating" | "reason" | "feedback">;

export type TrainResults = {
  status: "loading" | "error" | "ready";
  error: unknown;
  reload: () => void;
  batches: PreviewBatch[];
  /** Finished versions, newest first. */
  versions: LoraVersion[];
  /** The version Publish ships: the one the creator picked, else the newest. */
  current: LoraVersion | null;
  /** That version's training test, rendered at every saved checkpoint. */
  test: PreviewBatch | null;
  epochs: number[];
  /** Each saved checkpoint's likeness to the creator's photo, where the test was scored. */
  likeness: CheckpointLikeness[];
  picked: Choice & { byCreator: boolean; byLikeness: boolean };
  /** The picked checkpoint's prompts by weights. */
  rows: MatrixRow[];
  unrated: number;
  total: number;
  ratingsOf: (batch: PreviewBatch) => RenderRating[];
  verdictOf: (batch: PreviewBatch, pathname: string) => Verdict | null;
  /** Saves a verdict at once and puts the old one back if the save fails. */
  rate: (batch: PreviewBatch, pathname: string, verdict: Verdict) => Promise<void>;
  ratingError: { cause: unknown; retry: () => void } | null;
};

/**
 * Everything Train's results read: the versions, the one that ships, its training test,
 * the picked checkpoint and weight, and the creator's thumbs, with this visit's changes
 * applied ahead of the next load.
 */
export function useTrainResults({
  workflow,
  target,
  runs,
}: {
  workflow: WorkflowDetail;
  target: TrainingTarget | null;
  runs: readonly Run[];
}): TrainResults {
  const { status, batches, error, reload } = usePreviews(workflow.id);
  const [overrides, setOverrides] = useState<ReadonlyMap<string, RenderRating>>(new Map());
  const [ratingError, setRatingError] = useState<TrainResults["ratingError"]>(null);

  const versions = target ? versionsOf(runs, target.id) : [];
  // A version that finishes while the screen is open brings its training test with it,
  // and the previews only poll while a batch is rendering, so they are read again.
  const newestRunId = versions[0]?.runId ?? null;
  const seenRunId = useRef(newestRunId);
  useEffect(() => {
    if (seenRunId.current === newestRunId) return;
    seenRunId.current = newestRunId;
    reload();
  }, [newestRunId, reload]);
  const current = versions.find((version) => version.runId === target?.shippedRunId) ?? versions[0] ?? null;
  const test = current ? trainingTestOf(batches, current.runId) : null;
  const epochs = checkpointEpochs(test);
  const likeness = checkpointLikeness(test);
  const picked = autoPick({
    epochs,
    likeness,
    chosenEpoch: current && target?.shippedRunId === current.runId ? target.shippedEpoch : null,
    chosenWeight: workflow.recommendedWeight,
  });
  const rows = matrixRows(test, picked.epoch);

  const ratingsOf = (batch: PreviewBatch): RenderRating[] => {
    const merged = new Map(batch.ratings.map((rating) => [rating.pathname, rating]));
    for (const [key, rating] of overrides) if (key.startsWith(`${batch.id}|`)) merged.set(rating.pathname, rating);
    return [...merged.values()].filter((rating) => rating.rating !== null || rating.reason !== null || rating.feedback);
  };
  const verdictOf = (batch: PreviewBatch, pathname: string) =>
    ratingsOf(batch).find((rating) => rating.pathname === pathname) ?? null;

  async function rate(batch: PreviewBatch, pathname: string, verdict: Verdict) {
    const key = `${batch.id}|${pathname}`;
    const before = verdictOf(batch, pathname);
    setOverrides((current) => new Map(current).set(key, { pathname, ...verdict }));
    setRatingError(null);
    try {
      await rateRender(workflow.id, batch.id, { pathname, ...verdict });
    } catch (cause) {
      setOverrides((current) => new Map(current).set(key, before ?? { pathname, rating: null, reason: null, feedback: null }));
      setRatingError({ cause, retry: () => void rate(batch, pathname, verdict) });
    }
  }

  const { unrated, total } = unratedCount(rows, test ? ratingsOf(test) : []);
  return { status, error, reload, batches, versions, current, test, epochs, likeness, picked, rows, unrated, total, ratingsOf, verdictOf, rate, ratingError };
}
