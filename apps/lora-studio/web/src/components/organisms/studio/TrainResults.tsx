import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode, Ref } from "react";

import { ThumbsDown, ThumbsUp } from "lucide-react";

import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { Skeleton } from "@/components/atoms/Skeleton";
import { ErrorText } from "@/components/atoms/ErrorText";
import { Label } from "@/components/atoms/Label";
import { Textarea } from "@/components/atoms/Textarea";
import { ActionError } from "@/components/molecules/ActionError";
import { Banner } from "@/components/molecules/Banner";
import { ChoiceChips } from "@/components/molecules/ChoiceChips";
import { ErrorState } from "@/components/molecules/ErrorState";
import { SkeletonGroup } from "@/components/molecules/SkeletonGroup";
import { t } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { cn } from "@/lib/cn";
import { errorCorrelationId, errorMessage } from "@/lib/error-message";
import { Link } from "@/lib/navigation";
import { routes } from "@/lib/routes";
import { useResource } from "@/lib/use-resource";
import { RATING_REASONS } from "@/services/preview";
import type { PreviewBatch, PreviewResultRender, RatingReason } from "@/services/preview";
import { getDeliverables } from "@/services/publishing";
import { getRetrainProposal, startTraining } from "@/services/training";
import type { RetrainProposal, Run, TrainingTarget } from "@/services/training";
import type { WorkflowDetail } from "@/services/workflows";

import { SWEEP_WEIGHTS } from "../wizard/preview-model";
import { estimateTraining, formatLearningRate, formatMinutes, formatUsd } from "../wizard/training-model";
import { useUrlState } from "../wizard/use-url-state";
import { CARD_HEADING, CARD_INTRO, TEXT_LINK } from "./card-text";
import { formatScore } from "./dataset-stage-model";
import { freeFix, matrixRows, renderAt } from "./train-results-model";
import type { Choice, MatrixRow } from "./train-results-model";
import type { TrainResults as Results, Verdict } from "./use-train-results";

/** An offer sits on the same quiet surface as the What's wrong panel it replaces: a choice, not a status. */
const OFFER = "rounded-2 bg-muted p-3";

/** The results' heading, where focus lands when a run the creator was watching finishes. */
export const RESULTS_TITLE_ID = "train-results-title";

/** Feedback notes are one short line the creator can read back. */
const NOTE_MAX_LENGTH = 300;

const REASON_KEY: Record<RatingReason, MessageKey> = {
  likeness: "wrong.reason_likeness",
  rigid: "wrong.reason_rigid",
  quality: "wrong.reason_quality",
  angle: "wrong.reason_angle",
};

const weightLabel = (weight: number) => weight.toFixed(1);

/** The test grid: prompts down the side, a column per weight; on a phone the prompt spans the row above its renders. */
const MATRIX_GRID = "grid grid-cols-3 gap-x-2 gap-y-3 sm:grid-cols-[minmax(140px,180px)_repeat(3,minmax(0,190px))] sm:gap-x-3";
const formatCount = (count: number) => new Intl.NumberFormat("en-US").format(count);

/** What the creator is saying is wrong: one render, or the version as a whole from Train again…. */
type Complaint = { batchId: string | null; pathname: string | null; rowKey: string | null; prompt: string | null };
/**
 * The fix offered for a reason: a free one first, then, once declined or when none exists,
 * a new version. It opens where What's wrong was, under the row it is about.
 */
type Fix = { reason: RatingReason; prompt: string | null; rowKey: string | null; candidate: Choice | null; declined: boolean };

/**
 * "How does it look?": the version that ships, its saved checkpoints, and its training
 * test as prompts by weights, each render rated where it sits. A thumbs-down asks what is
 * wrong, then offers a checkpoint or weight this version already saved before it offers
 * to train a new version with one change.
 */
export function TrainResults({
  workflow,
  target,
  runs,
  results,
  onPick,
  onTrainStarted,
}: {
  workflow: WorkflowDetail;
  target: TrainingTarget;
  runs: readonly Run[];
  results: Results;
  /** Ships a checkpoint and weight of the shown version. */
  onPick: (choice: Choice) => Promise<void>;
  onTrainStarted: () => void;
}) {
  const { status, error, reload, current, test, epochs, likeness, picked, ratingError } = results;
  const likenessOf = new Map(likeness.map((checkpoint) => [checkpoint.epoch, checkpoint.best]));
  // The checkpoint on view and the open comparison live in the address, so a refresh or a
  // shared link opens the same view. Read from it alone, so they change in one update.
  const [epochParam, setEpochParam] = useUrlState("epoch");
  const [compareParam, setCompareParam] = useUrlState("compare");
  const viewed = epochParam === null ? null : Number(epochParam);
  const viewedEpoch = viewed !== null && epochs.includes(viewed) ? viewed : picked.epoch;
  const setViewed = (epoch: number) => setEpochParam(String(epoch));
  const rows = matrixRows(test, viewedEpoch);
  const rowKeys = new Set(rows.map((row) => row.key));
  const comparing = compareParam === "1";
  const pickedLine = useRef<HTMLParagraphElement>(null);
  const [complaint, setComplaint] = useState<Complaint | null>(null);
  const [fix, setFix] = useState<Fix | null>(null);
  const [picking, setPicking] = useState<string | null>(null);
  const [pickError, setPickError] = useState<{ cause: unknown; retry: () => void } | null>(null);
  const currentRun = runs.find((run) => run.id === current?.runId) ?? null;
  const latestRun = runs.filter((run) => run.targetId === target.id).sort((a, b) => b.runNumber - a.runNumber)[0] ?? null;

  /**
   * Ships a checkpoint and weight. The control that asked for it usually goes away with
   * the change, so focus moves to the line that names the pick.
   */
  async function pick(choice: Choice): Promise<boolean> {
    const key = `${choice.epoch}:${choice.weight}`;
    setPicking(key);
    setPickError(null);
    try {
      await onPick(choice);
      setViewed(choice.epoch);
      pickedLine.current?.focus();
      return true;
    } catch (cause) {
      setPickError({ cause, retry: () => void pick(choice) });
      return false;
    } finally {
      setPicking(null);
    }
  }
  /** Only the pressed pick control shows busy; the others are blocked until it settles. */
  const pickBlocked = (choice: Choice) => picking !== null && picking !== `${choice.epoch}:${choice.weight}`;

  function rate(batch: PreviewBatch, row: MatrixRow, render: PreviewResultRender, value: 1 | -1) {
    const before = results.verdictOf(batch, render.pathname);
    const pressedAgain = before?.rating === value;
    // A second press takes the thumb back; a thumbs-up clears the reason it no longer needs.
    const verdict: Verdict = pressedAgain
      ? { rating: null, reason: null, feedback: before?.feedback ?? null }
      : { rating: value, reason: value === -1 ? (before?.reason ?? null) : null, feedback: before?.feedback ?? null };
    void results.rate(batch, render.pathname, verdict);
    if (value === -1 && !pressedAgain) {
      setFix(null);
      setComplaint({ batchId: batch.id, pathname: render.pathname, rowKey: row.key, prompt: row.prompt });
    } else if (complaint?.pathname === render.pathname) {
      setComplaint(null);
    }
  }

  function findFix(reason: RatingReason, note: string | null) {
    if (!complaint) return;
    if (complaint.batchId && complaint.pathname && test) {
      void results.rate(test, complaint.pathname, { rating: -1, reason, feedback: note });
    }
    const ratedDown = (at: Choice) => {
      if (!test || !complaint.prompt) return false;
      const render = renderAt(test, complaint.prompt, at);
      return render ? results.verdictOf(test, render.pathname)?.rating === -1 : false;
    };
    setFix({ reason, prompt: complaint.prompt, rowKey: complaint.rowKey, candidate: freeFix({ reason, picked, epochs, ratedDown }), declined: false });
    setComplaint(null);
  }

  const verdictOf = (render: PreviewResultRender) => (test ? results.verdictOf(test, render.pathname) : null);
  const complaintVerdict = complaint?.pathname && test ? results.verdictOf(test, complaint.pathname) : null;
  const whatsWrong = complaint ? (
    <WhatsWrong
      key={complaint.pathname ?? "version"}
      title={complaint.pathname ? t("wrong.title") : t("wrong.title_version", { version: (current?.runNumber ?? 0) + 1 })}
      initialReason={complaintVerdict?.reason ?? null}
      initialNote={complaintVerdict?.feedback ?? ""}
      onFind={findFix}
      onCancel={() => setComplaint(null)}
    />
  ) : null;
  const offer = fix ? (
    fix.candidate && !fix.declined ? (
      <FreeFixOffer
        fix={fix}
        candidate={fix.candidate}
        test={test!}
        busy={picking === `${fix.candidate.epoch}:${fix.candidate.weight}`}
        onUse={async () => {
          if (await pick(fix.candidate!)) setFix(null);
        }}
        onDecline={() => setFix({ ...fix, declined: true })}
      />
    ) : (
      <PaidFixOffer
        workflow={workflow}
        target={target}
        reason={fix.reason}
        currentRun={currentRun}
        onStarted={() => {
          setFix(null);
          onTrainStarted();
        }}
      />
    )
  ) : null;
  // What's wrong and its offer open under their row while it is on view, else under the grid.
  const underRow = (rowKey: string | null) => rowKey !== null && rowKeys.has(rowKey);

  return (
    <Card className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <div className="grid gap-1">
        <h2 id={RESULTS_TITLE_ID} tabIndex={-1} className={CARD_HEADING}>
          {t("results.title")}
        </h2>
        {current && epochs.length > 0 ? (
          <p ref={pickedLine} tabIndex={-1} aria-live="polite" className={CARD_INTRO}>
            {t("results.picked", { version: current.runNumber, epoch: picked.epoch, weight: weightLabel(picked.weight) })}
          </p>
        ) : null}
      </div>

      {latestRun && latestRun.id !== currentRun?.id && (latestRun.status === "failed" || latestRun.status === "terminated") ? (
        <Banner intent="bad" role="status">
          {t(latestRun.status === "failed" ? "results.version_failed" : "results.version_stopped", { version: latestRun.runNumber })}
        </Banner>
      ) : null}

      {ratingError ? <ActionError error={ratingError.cause} fallbackKey="test.rating_error" onRetry={ratingError.retry} /> : null}
      {pickError ? <ActionError error={pickError.cause} fallbackKey="results.pick_error" onRetry={pickError.retry} /> : null}

      {status === "loading" ? (
        <ResultsSkeleton />
      ) : status === "error" ? (
        <ErrorState title={errorMessage(error, "test.load_error")} correlationId={errorCorrelationId(error)} onRetry={reload} />
      ) : !test || rows.length === 0 ? (
        <p className="m-[0px] text-200 text-muted-foreground">{t("results.no_test")}</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span id="checkpoint-pills" className="text-caption text-muted-foreground">
              {t("results.checkpoint")}
            </span>
            <ChoiceChips
              labelledBy="checkpoint-pills"
              value={String(viewedEpoch)}
              onValueChange={(epoch) => setViewed(Number(epoch))}
              chipClassName="tabular-nums max-sm:min-w-(--touch-target-min) max-sm:justify-center"
              options={epochs.map((epoch) => ({
                value: String(epoch),
                label: [
                  epoch === picked.epoch ? t("results.epoch_picked", { epoch }) : t("results.epoch", { epoch }),
                  likenessOf.has(epoch) ? t("results.epoch_likeness", { score: formatScore(likenessOf.get(epoch)!) }) : "",
                ].join(""),
              }))}
            />
            {viewedEpoch !== picked.epoch ? (
              <Button
                size="sm"
                busy={picking === `${viewedEpoch}:${picked.weight}`}
                disabled={pickBlocked({ epoch: viewedEpoch, weight: picked.weight })}
                onClick={() => void pick({ epoch: viewedEpoch, weight: picked.weight })}
              >
                {t("fix.use", { epoch: viewedEpoch, weight: weightLabel(picked.weight) })}
              </Button>
            ) : null}
            {epochs.length > 1 ? (
              <Button
                size="inline"
                variant="link"
                className={cn(TEXT_LINK, "sm:ml-auto")}
                aria-expanded={comparing}
                onClick={() => setCompareParam(comparing ? null : "1")}
              >
                {t(comparing ? "results.compare_hide" : "results.compare")}
              </Button>
            ) : null}
          </div>

          {comparing ? (
            <CheckpointComparison batch={test} epochs={epochs} viewed={viewedEpoch} picked={picked} onView={setViewed} />
          ) : null}

          <div role="table" aria-label={t("results.matrix_label", { epoch: viewedEpoch })} className={MATRIX_GRID}>
            <div role="row" className="contents">
              <span role="columnheader" className="max-sm:hidden" />
              {SWEEP_WEIGHTS.map((weight) => {
                const isPicked = weight === picked.weight;
                return (
                  // Every header has two lines, the weight then its action or mark, so the
                  // three columns start level.
                  <span key={weight} role="columnheader" className="grid content-start gap-1 text-caption text-muted-foreground tabular-nums">
                    <span className="whitespace-nowrap">{t("test.weight_column", { weight: weightLabel(weight) })}</span>
                    <span className="flex min-h-[1lh] items-center text-200 whitespace-nowrap max-sm:min-h-(--touch-target-min)">
                      {!isPicked ? (
                        <Button
                          size="inline"
                          variant="link"
                          className={cn(TEXT_LINK, "w-fit")}
                          busy={picking === `${viewedEpoch}:${weight}`}
                          disabled={pickBlocked({ epoch: viewedEpoch, weight })}
                          onClick={() => void pick({ epoch: viewedEpoch, weight })}
                        >
                          {t("results.use_weight", { weight: weightLabel(weight) })}
                        </Button>
                      ) : viewedEpoch === picked.epoch ? (
                        t("results.weight_picked")
                      ) : null}
                    </span>
                  </span>
                );
              })}
            </div>
            {rows.map((row, index) => (
              <MatrixRowView
                key={row.key}
                row={row}
                labelWeights={index > 0}
                verdictOf={verdictOf}
                onRate={(render, value) => rate(test, row, render, value)}
                after={complaint?.rowKey === row.key ? whatsWrong : fix?.rowKey === row.key ? offer : null}
              />
            ))}
          </div>

          <p className="m-[0px] text-caption text-muted-foreground">
            {t(picked.byCreator ? "results.rule_creator" : picked.byLikeness ? "results.rule_likeness" : "results.rule_auto")}
          </p>

          {complaint && !underRow(complaint.rowKey) ? whatsWrong : null}
          {fix && !underRow(fix.rowKey) ? offer : null}
        </>
      )}

      {status === "ready" ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button
            className="max-sm:w-full"
            onClick={() => {
              setFix(null);
              setComplaint({ batchId: null, pathname: null, rowKey: null, prompt: null });
            }}
          >
            {t("results.train_again")}
          </Button>
          <DownloadLink workflowId={workflow.id} targetId={target.id} epoch={picked.epoch} shipped={`${target.shippedRunId}:${target.shippedEpoch}`} />
        </div>
      ) : null}
    </Card>
  );
}

/** One prompt's row: its words, then a render per weight, each with a thumb up and down. */
function MatrixRowView({
  row,
  labelWeights,
  verdictOf,
  onRate,
  after,
}: {
  row: MatrixRow;
  /** A phone shows the column headers only above the first row, so later rows name their weights. */
  labelWeights: boolean;
  verdictOf: (render: PreviewResultRender) => Verdict | null;
  onRate: (render: PreviewResultRender, value: 1 | -1) => void;
  after: ReactNode;
}) {
  const [promptOpen, setPromptOpen] = useState(false);
  // The creator's words caption the row; the prompt the model was given is one press away.
  const promptDiffers = row.prompt !== row.words;
  return (
    <>
      <div role="row" className="contents">
        <span role="rowheader" className="col-span-3 grid content-start gap-1 sm:col-span-1">
          <span className="text-200 font-medium [overflow-wrap:anywhere] sm:font-normal">{row.words}</span>
          {promptDiffers ? (
            <Button
              size="inline"
              variant="link"
              className={cn(TEXT_LINK, "w-fit")}
              aria-expanded={promptOpen}
              onClick={() => setPromptOpen((open) => !open)}
            >
              {t(promptOpen ? "results.prompt_hide" : "results.prompt_show")}
            </Button>
          ) : null}
          {promptOpen ? <span className="text-caption text-muted-foreground [overflow-wrap:anywhere]">{row.prompt}</span> : null}
        </span>
        {row.cells.map(({ weight, render }) => {
          const verdict = render ? verdictOf(render) : null;
          return (
            <div key={weight} role="cell" className="grid min-w-[0px] content-start gap-2">
              {labelWeights ? (
                <span aria-hidden className="text-caption text-muted-foreground tabular-nums sm:hidden">
                  {t("test.weight_column", { weight: weightLabel(weight) })}
                </span>
              ) : null}
              {render ? (
                <>
                  <img
                    src={render.url}
                    alt={t("results.render_alt", { prompt: row.words, weight: weightLabel(weight) })}
                    className={cn(
                      "block aspect-square w-full max-w-[190px] rounded-control bg-muted object-cover",
                      verdict?.rating === -1 && "outline-2 outline-offset-2 outline-primary",
                    )}
                  />
                  <div className="flex gap-1" data-unrated={verdict?.rating ? undefined : ""}>
                    <Thumb value={1} pressed={verdict?.rating === 1} label={t("results.rate_up", { prompt: row.words, weight: weightLabel(weight) })} onPress={() => onRate(render, 1)} />
                    <Thumb value={-1} pressed={verdict?.rating === -1} label={t("results.rate_down", { prompt: row.words, weight: weightLabel(weight) })} onPress={() => onRate(render, -1)} />
                  </div>
                </>
              ) : (
                <span className="block aspect-square w-full max-w-[190px] rounded-control bg-muted" />
              )}
            </div>
          );
        })}
      </div>
      {after ? (
        <div role="row" className="contents">
          <div role="cell" className="col-span-3 sm:col-span-4">
            {after}
          </div>
        </div>
      ) : null}
    </>
  );
}

function Thumb({ value, pressed, label, onPress }: { value: 1 | -1; pressed: boolean; label: string; onPress: () => void }) {
  const Icon = value === 1 ? ThumbsUp : ThumbsDown;
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-label={label}
      onClick={onPress}
      className={cn(
        "grid h-[40px] min-w-[0px] flex-1 cursor-pointer place-items-center rounded-control border sm:max-w-[56px]",
        "pointer-coarse:min-h-(--touch-target-min)",
        pressed
          ? value === 1
            ? "border-success-border bg-success-subtle text-foreground"
            : "border-primary bg-primary-subtle text-foreground"
          : "border-border bg-card text-foreground hover:bg-muted",
      )}
    >
      <Icon aria-hidden className="size-(--icon-size-sm)" />
    </button>
  );
}

/**
 * What is wrong, opened right under the render it is about: four reasons, an optional
 * note, and Find a fix. The first reason takes focus; Esc closes it.
 */
function WhatsWrong({
  title,
  initialReason,
  initialNote,
  onFind,
  onCancel,
}: {
  title: string;
  initialReason: RatingReason | null;
  initialNote: string;
  onFind: (reason: RatingReason, note: string | null) => void;
  onCancel: () => void;
}) {
  const [reason, setReason] = useState<RatingReason | null>(initialReason);
  const [note, setNote] = useState(initialNote);
  const [missing, setMissing] = useState(false);
  const reasons = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const focusFirstReason = () => reasons.current?.querySelector("button")?.focus();
  const opener = useRef<Element | null>(null);
  const titleId = "whats-wrong-title";
  const noteId = "whats-wrong-note";

  useEffect(() => {
    opener.current = document.activeElement;
    focusFirstReason();
  }, []);

  const close = useCallback(() => {
    onCancel();
    if (opener.current instanceof HTMLElement && opener.current.isConnected) opener.current.focus();
  }, [onCancel]);

  // Esc from anywhere inside the panel closes it. A listener on the element, since the
  // section itself is not a control.
  useEffect(() => {
    const element = panel.current;
    if (!element) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      close();
    };
    element.addEventListener("keydown", onKeyDown);
    return () => element.removeEventListener("keydown", onKeyDown);
  }, [close]);

  return (
    <section ref={panel} aria-labelledby={titleId} className={cn(OFFER, "grid gap-3")}>
      <h3 id={titleId} className="m-[0px] text-300 font-semibold">
        {title}
      </h3>
      <ChoiceChips
        ref={reasons}
        labelledBy={titleId}
        value={reason}
        onValueChange={(each) => {
          setReason(each);
          setMissing(false);
        }}
        chipClassName="whitespace-normal text-left"
        options={RATING_REASONS.map((each) => ({ value: each, label: t(REASON_KEY[each]) }))}
      />
      {missing ? <ErrorText>{t("wrong.pick_reason")}</ErrorText> : null}
      <div className="grid gap-1">
        <Label htmlFor={noteId}>{t("wrong.note")}</Label>
        <Textarea id={noteId} rows={2} maxLength={NOTE_MAX_LENGTH} value={note} onChange={(event) => setNote(event.target.value)} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          size="sm"
          className="max-sm:flex-1"
          onClick={() => {
            if (!reason) {
              setMissing(true);
              focusFirstReason();
              return;
            }
            onFind(reason, note.trim() || null);
          }}
        >
          {t("wrong.find_fix")}
        </Button>
        <Button size="sm" className="max-sm:flex-1" onClick={close}>
          {t("wrong.cancel")}
        </Button>
      </div>
    </section>
  );
}

/** A checkpoint or weight this version already saved that may answer the thumbs-down. */
function FreeFixOffer({
  fix,
  candidate,
  test,
  busy,
  onUse,
  onDecline,
}: {
  fix: Fix;
  candidate: Choice;
  test: PreviewBatch;
  busy: boolean;
  onUse: () => Promise<void>;
  onDecline: () => void;
}) {
  const prompt = fix.prompt ?? matrixRows(test, candidate.epoch)[0]?.prompt ?? null;
  const render = prompt ? renderAt(test, prompt, candidate) : null;
  const weight = weightLabel(candidate.weight);
  const titleId = "fix-offer-title";
  const use = useRef<HTMLButtonElement>(null);
  // The panel that asked for the fix is gone, so focus moves to the offer's own action.
  useEffect(() => use.current?.focus(), []);
  return (
    <section aria-labelledby={titleId} className={cn(OFFER, "flex flex-wrap items-center gap-3")}>
      {render ? <img src={render.url} alt="" className="size-[56px] rounded-control bg-card object-cover" /> : null}
      <div className="grid min-w-[0px] flex-1 basis-[200px] gap-1">
        <strong id={titleId} className="font-semibold">
          {t(fix.reason === "likeness" ? "fix.free_likeness" : fix.reason === "rigid" ? "fix.free_rigid" : "fix.free_quality", {
            epoch: candidate.epoch,
            weight,
          })}
        </strong>
        <span className="text-caption text-muted-foreground">{t("fix.free_note")}</span>
      </div>
      <div className="flex flex-wrap gap-2 max-sm:w-full">
        <Button ref={use} variant="primary" size="sm" className="max-sm:flex-1" busy={busy} onClick={() => void onUse()}>
          {t("fix.use", { epoch: candidate.epoch, weight })}
        </Button>
        <Button size="sm" className="max-sm:flex-1" onClick={onDecline}>
          {t("fix.decline")}
        </Button>
      </div>
    </section>
  );
}

/**
 * Training a new version with the one change the reason maps to, with what changes, how
 * long it takes and what it costs. A dataset gap sends the creator to Dataset instead.
 */
function PaidFixOffer({
  workflow,
  target,
  reason,
  currentRun,
  onStarted,
}: {
  workflow: WorkflowDetail;
  target: TrainingTarget;
  reason: RatingReason;
  currentRun: Run | null;
  onStarted: () => void;
}) {
  const load = useCallback(
    (signal: AbortSignal) => getRetrainProposal(workflow.id, { targetId: target.id, reason }, { signal }),
    [workflow.id, target.id, reason],
  );
  const { status, data: proposal, error, reload } = useResource(load);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<unknown>(null);
  const datasetHref = routes.studioStage(workflow.id, "dataset");
  const holder = useRef<HTMLDivElement>(null);
  const action = useRef<HTMLElement>(null);
  // Focus moves to the offer as it opens, then to its action once the proposal is in.
  useEffect(() => {
    (action.current ?? holder.current)?.focus();
  }, [status, proposal?.kind]);

  async function train() {
    setStarting(true);
    setStartError(null);
    try {
      await startTraining(workflow.id, { target_ids: [target.id], reason });
      onStarted();
    } catch (cause) {
      setStartError(cause);
    } finally {
      setStarting(false);
    }
  }

  const body =
    status === "loading" ? (
      <p className="m-[0px] text-200 text-muted-foreground">{t("fix.loading")}</p>
    ) : status === "error" || !proposal ? (
      <ErrorState title={errorMessage(error, "fix.error")} correlationId={errorCorrelationId(error)} onRetry={reload} />
    ) : proposal.kind !== "retrain" ? (
      <div className={cn(OFFER, "flex flex-wrap items-center gap-3")}>
        <span className="min-w-[0px] flex-1 basis-[200px] text-200">{t(proposal.kind === "dataset" ? "fix.dataset_gap" : "fix.exhausted")}</span>
        <Link ref={action as Ref<HTMLAnchorElement>} href={datasetHref} className={TEXT_LINK}>
          {t("fix.go_dataset")}
        </Link>
      </div>
    ) : (
      <RetrainOffer
        proposal={proposal}
        reason={reason}
        currentRun={currentRun}
        datasetHref={datasetHref}
        starting={starting}
        startError={startError}
        actionRef={action as Ref<HTMLButtonElement>}
        onTrain={() => void train()}
      />
    );
  return (
    <div ref={holder} tabIndex={-1} className="outline-none">
      {body}
    </div>
  );
}

/** Version N with its one change, what it is for, how long it takes and what it costs. */
function RetrainOffer({
  proposal,
  reason,
  currentRun,
  datasetHref,
  starting,
  startError,
  actionRef,
  onTrain,
}: {
  proposal: RetrainProposal;
  reason: RatingReason;
  currentRun: Run | null;
  datasetHref: string;
  starting: boolean;
  startError: unknown;
  actionRef: Ref<HTMLButtonElement>;
  onTrain: () => void;
}) {
  const estimate = estimateTraining(proposal.family, proposal.steps.to);
  const titleId = "retrain-offer-title";
  return (
    <div className="grid gap-2">
      <section aria-labelledby={titleId} className={cn(OFFER, "flex flex-wrap items-center gap-3")}>
        <div className="grid min-w-[0px] flex-1 basis-[220px] gap-1">
          <strong id={titleId} className="font-semibold">
            {t("fix.paid_title", { version: proposal.version, change: describeChange(proposal, currentRun) })}
          </strong>
          <span className="text-caption text-muted-foreground">
            {[
              t("fix.paid_for", { reason: t(REASON_KEY[reason]) }),
              proposal.capped ? t(proposal.steps.to >= proposal.steps.from ? "fix.capped_max" : "fix.capped_min") : null,
              t("fix.paid_cost", { time: formatMinutes(estimate.seconds), usd: formatUsd(estimate.usd) }),
              t("fix.version_stays", { version: proposal.version - 1 }),
            ]
              .filter(Boolean)
              .join(" ")}
          </span>
        </div>
        <Button ref={actionRef} variant="primary" size="sm" className="max-sm:w-full" busy={starting} onClick={onTrain}>
          {t("fix.train", { version: proposal.version })}
        </Button>
      </section>
      {startError ? <ActionError error={startError} fallbackKey="train.start_error" onRetry={onTrain} /> : null}
      {proposal.suggestsDatasetFix ? (
        <p className="m-[0px] text-caption text-muted-foreground">
          {t("fix.dataset_first")}{" "}
          <Link href={datasetHref} className={TEXT_LINK}>
            {t("fix.go_dataset")}
          </Link>
        </p>
      ) : null}
    </div>
  );
}

/** The change in words, technical terms kept: "20% more steps (1,600 → 1,920), your photos and face crops repeated 5×". */
function describeChange(proposal: RetrainProposal, currentRun: Run | null): string {
  const parts: string[] = [];
  const { from, to } = proposal.steps;
  if (to !== from) {
    const percent = Math.round((Math.abs(to - from) / from) * 100);
    parts.push(t(to > from ? "fix.more_steps" : "fix.fewer_steps", { percent, from: formatCount(from), to: formatCount(to) }));
  }
  if (proposal.photoRepeats > (currentRun?.trainedWith?.photoRepeats ?? 0)) parts.push(t("fix.photo_repeats", { count: proposal.photoRepeats }));
  if (proposal.lr.to !== proposal.lr.from) {
    parts.push(t("fix.learning_rate", { from: formatLearningRate(proposal.lr.from), to: formatLearningRate(proposal.lr.to) }));
  }
  return parts.join(", ");
}

/** The picked checkpoint's file, as Publish will ship it. */
function DownloadLink({ workflowId, targetId, epoch, shipped }: { workflowId: string; targetId: string; epoch: number; shipped: string }) {
  const load = useCallback(
    (signal: AbortSignal) => getDeliverables(workflowId, { signal }),
    // A new pick ships another file, so the link is read again.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `shipped` stands for the pick.
    [workflowId, shipped],
  );
  const { status, data } = useResource(load);
  const file = data?.targets.find((each) => each.targetId === targetId)?.final ?? null;
  // Its place is kept while the file list loads, so the link does not push in late.
  if (status === "loading") return <Skeleton className="h-3 w-[calc(var(--spacing-6)*3)]" />;
  if (!file) return null;
  return (
    <a href={file.url} download className={TEXT_LINK}>
      {t("results.download", { epoch: file.epoch ?? epoch })}
    </a>
  );
}

/** The results' shape while they load: the checkpoint pills, then two rows of a prompt and its renders. */
function ResultsSkeleton() {
  return (
    <SkeletonGroup>
      <div className="flex flex-wrap items-center gap-2">
        {Array.from({ length: 5 }, (_, index) => (
          <Skeleton key={index} className="h-4 w-6 rounded-round" />
        ))}
      </div>
      <div className={MATRIX_GRID}>
        {Array.from({ length: 2 }, (_, row) => (
          <div key={row} className="contents">
            <Skeleton className="col-span-3 h-3 w-3/4 sm:col-span-1" />
            {SWEEP_WEIGHTS.map((weight) => (
              <Skeleton key={weight} className="aspect-square w-full max-w-[190px] rounded-control" />
            ))}
          </div>
        ))}
      </div>
    </SkeletonGroup>
  );
}

/**
 * The test's prompts at every saved checkpoint, side by side at the picked weight. Later
 * checkpoints look more like the photos; past a point they copy them. Choosing a column
 * shows that checkpoint's renders in the grid.
 */
function CheckpointComparison({
  batch,
  epochs,
  viewed,
  picked,
  onView,
}: {
  batch: PreviewBatch;
  epochs: number[];
  viewed: number;
  picked: Choice;
  onView: (epoch: number) => void;
}) {
  const prompts = matrixRows(batch, epochs.at(-1) ?? 0).map((row) => row.prompt);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
      <p className="m-[0px] text-caption text-muted-foreground">{t("results.compare_hint", { weight: weightLabel(picked.weight) })}</p>
      <div role="group" aria-label={t("results.compare_label")} className="overflow-x-auto">
        <div className="grid auto-cols-[minmax(88px,140px)] grid-flow-col gap-2 pb-1">
          {epochs.map((epoch) => (
            <button
              key={epoch}
              type="button"
              aria-pressed={epoch === viewed}
              className={cn(
                "grid cursor-pointer content-start gap-1 rounded-control border border-transparent bg-transparent p-1 text-left",
                "hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring",
                epoch === viewed && "border-ring bg-accent",
              )}
              onClick={() => onView(epoch)}
            >
              {prompts.map((prompt) => {
                const render = renderAt(batch, prompt, { epoch, weight: picked.weight });
                return render ? (
                  <img key={prompt} src={render.url} alt="" className="block aspect-square w-full rounded-control bg-muted object-cover" />
                ) : (
                  <span key={prompt} className="block aspect-square w-full rounded-control bg-muted" />
                );
              })}
              <span className={cn("text-caption tabular-nums", epoch === viewed ? "font-semibold text-foreground" : "text-muted-foreground")}>
                {epoch === picked.epoch ? t("results.epoch_picked", { epoch }) : t("results.epoch", { epoch })}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

