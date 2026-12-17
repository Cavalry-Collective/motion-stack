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
  /** Whether the instruction holds a change that nothing has used or saved yet. */
  onDirtyChange: (dirty: boolean) => void;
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
      <a href={item.url} target="_blank" rel="noreferrer" className="relative block overflow-hidden rounded-1 border border-border bg-muted">
        <img
          src={item.url}
          alt={label}
          // The side panel's picture is where a tile's picture travels to (image-travel.ts).
          data-drawer-image={asSheet ? undefined : ""}
          // A phone's sheet keeps the picture short so the fields stay in reach.
          className={cn(
            "block h-auto w-full object-contain",
            asSheet ? "max-h-[calc(var(--spacing-6)*3)]" : "max-h-[calc(var(--spacing-6)*5)]",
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
  const dirty = instructionEdited || refinementUnsent;
  useEffect(() => {
    onDirtyChange(open && dirty);
  }, [open, dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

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

  const refineShown = phase === "review" && Boolean(item) && !failed;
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

  const regenerateShown = phase === "review" && Boolean(item) && !yourPhoto;
  const hasActions = phase === "instructions" || regenerateShown || canRemove;

  const body = (
    <>
      {slot?.band ? <p className="m-0 text-caption text-muted-foreground">{t(BAND_TITLE_KEY[slot.band])}</p> : null}
      {failed && item?.error ? (
        <p className="m-0 text-caption text-destructive">
          {isStopped(item) ? t("dataset.status_stopped") : workerFailureMessage(item.error, "image")}
        </p>
      ) : null}

      {refineShown ? (
        <Inset className="grid gap-2">
          <Field label={t("review.tweak_label")}>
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
        </Inset>
      ) : null}

      {phase === "review" ? <LikenessDetail entry={entry} /> : null}

      {/* Read-only: a caption describes its image, so it is rewritten with the image and
          never edited by hand. Written in one pass before training; until then it is empty. */}
      {captionShown ? (
        <div className="grid gap-1">
          <span className="text-200 font-medium">
            {t("dataset.caption")}{" "}
            <span className="text-caption font-normal text-muted-foreground">{t("dataset.caption_auto_note")}</span>
          </span>
          <p className="m-0 text-200 [overflow-wrap:anywhere] whitespace-pre-wrap text-foreground">{item?.caption}</p>
        </div>
      ) : null}

      {phase !== "compose" && !yourPhoto ? (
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
      ) : null}

      {/* A footer that stays at the bottom of the panel while the fields scroll under it,
          so the image's actions are in view however tall the panel is. */}
      {hasActions || feedbackFor("footer") ? (
        <div
          className={cn(
            "sticky bottom-[calc(-1*var(--box-padding-lg))] z-1 grid gap-2 border-t border-border bg-card",
            "mx-[calc(-1*var(--box-padding-lg))] mb-[calc(-1*var(--box-padding-lg))] px-(--box-padding-lg) py-3",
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
                  variant="danger"
                  className="ml-auto"
                  busy={busyOn("remove")}
                  disabled={busy && !busyOn("remove")}
                  onClick={press("remove", onRemove)}
                >
                  {t("dataset.remove_image")}
                </Button>
              ) : null}
            </div>
          ) : null}
          {feedbackFor("footer")}
        </div>
      ) : null}
    </>
  );

  if (asSheet) {
    return (
      <Sheet
        open={open}
        title={label}
        actions={closeButton}
        media={media}
        onClose={onClose}
        onEscapeKeyDown={(event) => {
          if (inTextField(event.target)) event.preventDefault();
        }}
      >
        {body}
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
    >
      {body}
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
  return (
    <section aria-label={t("likeness.title")} className="grid gap-2">
      <span className="text-200 font-medium">
        {t("likeness.title")}{" "}
        <span className="text-caption font-normal text-muted-foreground">
          {t(check.status === "drifted" ? "likeness.drifted_note" : "likeness.passed_note")}
        </span>
      </span>
      <dl className="m-0 grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-3 gap-y-1 text-200 tabular-nums">
        {check.criteria.map(({ criterion, score, threshold, passed }) => (
          <div key={criterion} className="contents">
            <dt className="text-muted-foreground">{t(CRITERION_KEY[criterion])}</dt>
            <dd className={cn("m-0", !passed && "font-medium text-warning")}>{formatScore(score)}</dd>
            <dd className="m-0 text-caption text-muted-foreground">
              {t(passed ? "likeness.passes" : "likeness.below", { threshold: formatScore(threshold) })}
            </dd>
          </div>
        ))}
      </dl>
      {check.reasons.length > 0 ? (
        <ul className="m-0 grid gap-1 pl-4 text-caption text-muted-foreground">
          {check.reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function inTextField(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && Boolean(target.closest("textarea, input"));
}
