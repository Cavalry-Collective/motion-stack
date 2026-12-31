import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { X } from "lucide-react";

import { Button } from "@/components/atoms/Button";
import { Inset } from "@/components/atoms/Inset";
import { StatusPill } from "@/components/atoms/StatusPill";
import { Textarea } from "@/components/atoms/Textarea";
import { Thumb } from "@/components/atoms/Thumb";
import { Field } from "@/components/molecules/Field";
import { Panel } from "@/components/molecules/Panel";
import { Sheet } from "@/components/molecules/Sheet";
import { t } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { cn } from "@/lib/cn";
import { workerFailureMessage } from "@/lib/error-message";

import { BAND_RATIO, BAND_TITLE_KEY, captionFor } from "../wizard/composition-model";
import { PlanFigure } from "../wizard/PlanFigure";
import type { GalleryEntry, LikenessCriterion } from "./dataset-stage-model";
import {
  displayLabel,
  formatScore,
  instructionFor,
  isReferencePhoto,
  isStopped,
  isWaiting,
  likenessCheck,
} from "./dataset-stage-model";
import type { DatasetPhase } from "./stage-model";

/** Which unsaved fields the drawer is holding. The leave warning names them from this. */
export type DrawerEdits = {
  instruction: boolean;
  refinement: boolean;
};

const CRITERION_KEY: Record<LikenessCriterion, MessageKey> = {
  identity: "likeness.identity",
  skin_texture: "likeness.skin_texture",
  physique: "likeness.physique",
  style: "likeness.style",
};

/** How long a write may run before the drawer says it is slow (services/http.ts READ_TIMEOUT_MS). */
export const SLOW_WRITE_MS = 10_000;

type DrawerAction = "save" | "regenerate-instruction" | "regenerate-image" | "refine" | "remove";

/**
 * The one drawer every Dataset phase opens a tile in (design/studio-redesign.html
 * `.drawer`). What it offers follows the phase: where the image sits in Compose; its
 * instruction in Instructions; its caption, instruction and a fresh render in Review.
 * Remove is always there. Beside the grid on a desktop; a modal sheet on a phone.
 */
export function ImageDrawer({
  entry,
  phase,
  busy,
  canRemove,
  removed = false,
  asSheet,
  open = true,
  actionError,
  onClose,
  onDirtyChange,
  onSaveInstruction,
  onRegenerateInstruction,
  onRegenerateImage,
  onRefineImage,
  onRemove,
}: {
  entry: GalleryEntry;
  phase: DatasetPhase;
  busy: boolean;
  canRemove: boolean;
  /** The photo is set aside. The footer offers Restore, and the picture is gray. */
  removed?: boolean;
  /** Render as a bottom sheet over the grid (narrow screens) instead of a side panel. */
  asSheet: boolean;
  /**
   * False while a dismissed sheet plays its drop. It stays mounted for that, and holds
   * nothing unsaved any more: the creator already chose to leave it.
   */
  open?: boolean;
  /** A failed write from this drawer, shown under the control that started it. */
  actionError?: ReactNode;
  onClose: () => void;
  /** Which fields hold a change that nothing has used or saved yet. */
  onDirtyChange: (edits: DrawerEdits) => void;
  onSaveInstruction: (text: string) => void;
  onRegenerateInstruction: () => void;
  onRegenerateImage: (instruction: string) => void;
  /** Edits the image on screen with a correction, leaving the planned instruction as it is. */
  onRefineImage: (refinement: string) => void;
  onRemove: () => void;
}) {
  const { slot, item } = entry;
  const [instruction, setInstruction] = useState(instructionFor(entry));
  const [instructionFrom, setInstructionFrom] = useState(instructionFor(entry));
  const [refinement, setRefinement] = useState("");
  // A rewrite or a regenerate elsewhere replaces what the fields hold.
  if (instructionFor(entry) !== instructionFrom) {
    setInstructionFrom(instructionFor(entry));
    setInstruction(instructionFor(entry));
  }

  // Which button started the write in flight, so only that one shows it, and which one
  // was pressed last, so its failure or slow note sits under it.
  const [pressed, setPressed] = useState<DrawerAction | null>(null);
  const [lastAction, setLastAction] = useState<DrawerAction | null>(null);
  const press = (action: DrawerAction, run: () => void) => () => {
    setPressed(action);
    setLastAction(action);
    run();
  };
  const busyOn = (action: DrawerAction) => busy && pressed === action;

  const [slow, setSlow] = useState(false);
  const [wasBusy, setWasBusy] = useState(busy);
  if (busy !== wasBusy) {
    setWasBusy(busy);
    if (!busy) {
      setSlow(false);
      setPressed(null);
    }
  }
  useEffect(() => {
    if (!busy) return;
    const timer = setTimeout(() => setSlow(true), SLOW_WRITE_MS);
    return () => clearTimeout(timer);
  }, [busy]);

  // The creator's own photo has no shot prompt and is never redrawn, so the drawer names
  // it the way the Review bar does and leaves out what only a generated image has.
  const yourPhoto = isReferencePhoto(entry);
  const label = yourPhoto
    ? t("dataset.reference_badge")
    : displayLabel(slot ? (slot.band ? captionFor(slot) : slot.label) : (item?.label ?? entry.key));
  const rendered = phase === "generating" || phase === "review";
  const waiting = rendered && (!item || isWaiting(item));
  const failed = item?.status === "failed";

  // The correction last sent. It stays in the box, read-only, until the new image lands,
  // and goes back to editable if the request fails, so a failure never loses it.
  const [sentRefinement, setSentRefinement] = useState<string | null>(null);
  // Try again under a failed Refine sends the same words without a press here.
  if (sentRefinement === null && busy && pressed === null && lastAction === "refine" && refinement.trim() !== "") {
    setSentRefinement(refinement.trim());
  }
  if (sentRefinement !== null && !busy && !waiting) {
    setSentRefinement(null);
    if (!actionError) setRefinement("");
  }
  const refining = sentRefinement !== null;
  const canRefine = !busy && !waiting && refinement.trim() !== "";

  // A pressed button disables itself, which would drop focus to the page and leave
  // Escape with nothing to close. Focus stays in the panel instead.
  const rootRef = useRef<HTMLElement>(null);
  const redoImage = (action: "refine" | "regenerate-image", send: () => void) => {
    setPressed(action);
    setLastAction(action);
    send();
    if (!asSheet) rootRef.current?.focus();
  };
  const refine = () =>
    redoImage("refine", () => {
      setSentRefinement(refinement.trim());
      onRefineImage(refinement.trim());
    });

  // While the image is being redone the panel says so over the picture, since the grid
  // tile that shows it may be under the panel.
  const redoing = rendered && Boolean(item?.url) && ((busy && (pressed === "refine" || pressed === "regenerate-image")) || waiting);
  const media =
    rendered && item?.url ? (
      <a href={item.url} target="_blank" rel="noreferrer" className="relative mx-auto block w-fit max-w-full overflow-hidden rounded-1 border border-border bg-muted">
        <img
          src={item.url}
          alt={label}
          // The side panel's picture is where a tile's picture travels to (image-travel.ts).
          data-drawer-image={asSheet ? undefined : ""}
          // The frame follows the photo. On a phone the picture is shorter so Refine
          // stays above the action bar.
          className={cn(
            "block h-auto w-auto max-w-full object-contain",
            asSheet ? "max-h-[calc(var(--spacing-6)*2)]" : "max-h-[calc(var(--spacing-6)*5)]",
            removed && "grayscale opacity-40",
          )}
        />
        {redoing ? (
          <span className="absolute top-[0px] right-[0px] bottom-[0px] left-[0px] grid place-items-center bg-scrim">
            <StatusPill>{refining ? t("review.status_refining") : t("dataset.status_waiting")}</StatusPill>
          </span>
        ) : null}
      </a>
    ) : (
      <Thumb ratio={slot?.band ? BAND_RATIO[slot.band] : "square"} tone="plain" caption={rendered ? (waiting ? t("dataset.status_waiting") : failed ? t(isStopped(item) ? "dataset.status_stopped" : "dataset.status_failed") : t("dataset.not_generated")) : undefined} className="mx-auto w-(--slot-min)">
        {!rendered && slot?.band && slot.attributes ? (
          <span className="absolute h-full w-full">
            <PlanFigure band={slot.band} attributes={slot.attributes} label={label} />
          </span>
        ) : null}
      </Thumb>
    );

  const instructionEdited = instruction.trim() !== instructionFor(entry);
  // A correction typed and not yet sent is unsaved work too.
  const refinementUnsent = !refining && refinement.trim() !== "";
  useEffect(() => {
    onDirtyChange(
      open
        ? { instruction: instructionEdited, refinement: refinementUnsent }
        : { instruction: false, refinement: false },
    );
  }, [open, instructionEdited, refinementUnsent, onDirtyChange]);
  useEffect(() => () => onDirtyChange({ instruction: false, refinement: false }), [onDirtyChange]);

  // Opening a tile moves focus into the side panel, so a keyboard or screen-reader user
  // learns it opened. The sheet's dialog moves focus itself.
  useEffect(() => {
    if (!asSheet) rootRef.current?.focus();
  }, [entry.key, asSheet]);

  // Escape closes, except inside a text field, where it belongs to the field.
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });
  useEffect(() => {
    const root = rootRef.current;
    if (!root || asSheet) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || inTextField(event.target)) return;
      event.stopPropagation();
      closeRef.current();
    };
    root.addEventListener("keydown", onKeyDown);
    return () => root.removeEventListener("keydown", onKeyDown);
  }, [asSheet]);

  // A message under a control low in the panel can sit below its fold or under the
  // footer, so the panel scrolls it to the middle when it appears.
  const feedbackRef = useRef<HTMLDivElement>(null);
  const hasFeedback = slow || Boolean(actionError);
  useEffect(() => {
    if (hasFeedback) feedbackRef.current?.scrollIntoView?.({ block: "center" });
  }, [hasFeedback]);

  const closeButton = (
    <Button variant="ghost" size="sm" aria-label={t("dataset.close")} onClick={onClose}>
      <X className="size-(--icon-size-sm)" aria-hidden />
    </Button>
  );

  const refineShown = phase === "review" && Boolean(item) && !failed && !removed;
  const captionShown = refineShown && Boolean(item?.caption);
  // A failure or a slow write is reported under the control that started it, so it is in
  // view beside what the creator just touched. The rest share the action footer.
  const feedbackAt =
    lastAction === "refine" && refineShown ? "refine" : "footer";
  const feedback =
    slow || actionError ? (
      <div ref={feedbackRef} className="grid gap-2">
        {slow ? (
          <p role="status" className="m-0 text-caption text-muted-foreground">
            {t("dataset.slow")}
          </p>
        ) : null}
        {actionError}
      </div>
    ) : null;
  const feedbackFor = (place: typeof feedbackAt) => (feedbackAt === place ? feedback : null);

  const regenerateShown = phase === "review" && Boolean(item) && !yourPhoto && !removed;
  const hasActions = phase === "instructions" || regenerateShown || canRemove;

  const changeFields = refineShown ? (
    <>
      <Field label={t("review.tweak_label")} optional hint={t("review.tweak_hint")}>
        <Textarea
          rows={2}
          value={refinement}
          placeholder={t("review.tweak_placeholder")}
          disabled={busy || waiting}
          onChange={(event) => setRefinement(event.target.value)}
          onKeyDown={(event) => {
            // ⌘/Ctrl+Enter sends; a plain Enter stays a new line.
            if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
            event.preventDefault();
            if (canRefine) refine();
          }}
        />
      </Field>
      <div>
        {/* No spinner: the status line under it carries the progress, and a spinner
            widened the button while it was pressed. */}
        <Button size="sm" variant="primary" disabled={!canRefine} onClick={refine}>
          {t("review.refine")}
        </Button>
      </div>
      {refining ? (
        <p role="status" className="m-0 text-caption text-muted-foreground">
          {t("review.refining_status", { text: sentRefinement })}
        </p>
      ) : null}
      {feedbackFor("refine")}
    </>
  ) : null;

  const shotPrompt =
    phase !== "compose" && !yourPhoto ? (
      <div className="grid gap-1">
        <Field label={t("dataset.instruction")}>
          <Textarea
            rows={5}
            value={instruction}
            disabled={busy || phase === "generating"}
            onChange={(event) => setInstruction(event.target.value)}
          />
        </Field>
        {/* Review has no Save: the instruction is read only by Regenerate image. */}
        {phase === "review" && instructionEdited ? (
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-caption">
            <span className="text-muted-foreground">{t("dataset.instruction_changed")}</span>
            <Button variant="link" size="inline" onClick={() => setInstruction(instructionFor(entry))}>
              {t("dataset.undo_change")}
            </Button>
          </div>
        ) : null}
      </div>
    ) : null;

  const caption = captionShown ? (
    // Read-only: a caption describes its image, so it is rewritten with the image and
    // never edited by hand. Written in one pass before training; until then it is empty.
    <div className="grid gap-1">
      <span className="text-200 font-medium">
        {t("dataset.caption")}{" "}
        <span className="text-caption font-normal text-muted-foreground">{t("dataset.caption_auto_note")}</span>
      </span>
      <p className="m-0 text-200 [overflow-wrap:anywhere] whitespace-pre-wrap text-foreground">{item?.caption}</p>
    </div>
  ) : null;

  const likeness = phase === "review" ? <LikenessDetail entry={entry} /> : null;
  const fieldCard =
    changeFields || (phase === "review" && shotPrompt) ? (
      <Inset className="grid gap-2">
        {changeFields}
        {phase === "review" ? shotPrompt : null}
      </Inset>
    ) : null;
  const scoreCard =
    likeness || caption ? (
      <Inset className={cn("grid gap-2", fieldCard && "mt-(--page-section-gap)")}>
        {likeness}
        {caption}
      </Inset>
    ) : null;

  const form = (
    <div className="grid gap-3">
      {slot?.band ? <p className="m-0 text-caption text-muted-foreground">{t(BAND_TITLE_KEY[slot.band])}</p> : null}
      {failed && item?.error ? (
        <p className="m-0 text-caption text-destructive">
          {isStopped(item) ? t("dataset.status_stopped") : workerFailureMessage(item.error, "image")}
        </p>
      ) : null}
      {fieldCard || scoreCard ? (
        <div>
          {fieldCard}
          {scoreCard}
        </div>
      ) : null}
      {phase === "review" ? null : shotPrompt}
    </div>
  );

  // The bar ends the column. It is not sticky, so it cannot cover the fields or the scores.
  const actionBar =
    hasActions || feedbackFor("footer") ? (
      <div
        className={cn(
          "grid shrink-0 gap-2 border-t border-border bg-card",
          "mx-[calc(-1*var(--box-padding-lg))] px-(--box-padding-lg) pt-3",
        )}
      >
          {hasActions ? (
            <div className="flex flex-wrap items-center gap-2">
              {phase === "instructions" ? (
                <>
                  <Button
                    size="sm"
                    busy={busyOn("save")}
                    disabled={(busy && !busyOn("save")) || !instructionEdited || !instruction.trim()}
                    onClick={press("save", () => onSaveInstruction(instruction.trim()))}
                  >
                    {t("dataset.save")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    busy={busyOn("regenerate-instruction")}
                    disabled={busy && !busyOn("regenerate-instruction")}
                    onClick={press("regenerate-instruction", onRegenerateInstruction)}
                  >
                    {slot?.handEdited ? t("dataset.reset") : t("dataset.regenerate")}
                  </Button>
                </>
              ) : null}
              {regenerateShown ? (
                <Button
                  size="sm"
                  busy={busyOn("regenerate-image")}
                  disabled={(busy && !busyOn("regenerate-image")) || waiting || !instruction.trim()}
                  onClick={() => redoImage("regenerate-image", () => onRegenerateImage(instruction.trim()))}
                >
                  {failed ? t("dataset.retry") : t("dataset.regenerate_image")}
                </Button>
              ) : null}
              {canRemove ? (
                <Button
                  size="sm"
                  variant={removed ? "secondary" : "danger"}
                  className="ml-auto"
                  busy={busyOn("remove")}
                  disabled={busy && !busyOn("remove")}
                  onClick={press("remove", onRemove)}
                >
                  {t(removed ? "dataset.restore" : "dataset.remove_image")}
                </Button>
              ) : null}
            </div>
          ) : null}
          {feedbackFor("footer")}
        </div>
      ) : null;

  if (asSheet) {
    return (
      <Sheet
        open={open}
        title={label}
        actions={closeButton}
        media={media}
        footer={actionBar ?? undefined}
        onClose={onClose}
        onEscapeKeyDown={(event) => {
          if (inTextField(event.target)) event.preventDefault();
        }}
      >
        {form}
      </Sheet>
    );
  }

  return (
    <Panel
      ref={rootRef}
      tabIndex={-1}
      role="region"
      aria-label={label}
      // Named during a transition inside the screen, so the panel can fade out on close.
      data-image-panel=""
      className="outline-none"
      title={label}
      actions={closeButton}
      media={media}
      footer={actionBar ?? undefined}
    >
      {form}
    </Panel>
  );
}

/**
 * The likeness check behind a tile's score: each criterion against its pass mark, and the
 * judge's reasons for anything it marked down.
 */
function LikenessDetail({ entry }: { entry: GalleryEntry }) {
  const check = likenessCheck(entry.item);
  if (!check) return null;
  if (check.status === "unavailable") {
    return <p className="m-0 text-caption text-muted-foreground">{t("likeness.unavailable")}</p>;
  }
  const missed = "font-medium text-warning";
  return (
    <section aria-label={t("likeness.title")} className="grid gap-2">
      <p className="m-0 text-200 font-medium">{t("likeness.title")}</p>
      <p className="m-0 text-caption text-muted-foreground">
        {t(check.status === "drifted" ? "likeness.drifted_note" : "likeness.passed_note")}
      </p>
      <table className="w-full border-collapse text-200">
        <thead>
          <tr>
            <th className="p-0" />
            <th className="p-0 pb-1 text-right text-caption font-normal text-muted-foreground">{t("likeness.score")}</th>
            <th className="p-0 pb-1 pl-3 text-right text-caption font-normal text-muted-foreground">{t("likeness.result")}</th>
            <th className="p-0 pb-1 pl-3 text-right text-caption font-normal text-muted-foreground">{t("likeness.minimum")}</th>
          </tr>
        </thead>
        <tbody>
          {check.criteria.map(({ criterion, score, threshold, passed }) => (
            <tr key={criterion} className="border-t border-border">
              <th scope="row" className="whitespace-nowrap py-1 pr-3 text-left font-normal text-muted-foreground">
                {t(CRITERION_KEY[criterion])}
              </th>
              <td className={cn("py-1 text-right tabular-nums", !passed && missed)}>{formatScore(score)}</td>
              <td className={cn("py-1 pl-3 text-right", !passed && missed)}>
                {t(passed ? "likeness.pass" : "likeness.fail")}
              </td>
              <td className="py-1 pl-3 text-right text-muted-foreground tabular-nums">{formatScore(threshold)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {check.reasons.length > 0 ? (
        <div className="grid gap-2">
          <p className="m-0 text-200 font-medium">{t("likeness.notes")}</p>
          <ul className="m-0 grid list-none gap-2 p-0 text-caption text-muted-foreground">
            {check.reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function inTextField(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && Boolean(target.closest("textarea, input"));
}
