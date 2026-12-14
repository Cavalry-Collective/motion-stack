import { useState } from "react";

import { ThumbsDown, ThumbsUp } from "lucide-react";

import { Tooltip } from "@/components/atoms/Tooltip";
import { t } from "@/i18n";
import { cn } from "@/lib/cn";
import type { RenderRating } from "@/services/preview";

/** Notes are short: one line the creator can read back on Train. */
export const FEEDBACK_MAX_LENGTH = 300;

type Verdict = Pick<RenderRating, "rating" | "feedback">;

/**
 * The creator's verdict on one render: thumbs up or down, and an optional one-line note.
 * On a mouse it appears over the dimmed image on hover or focus; on a touch screen it sits
 * under the image, since there is no hover. A badge in the corner keeps a given verdict
 * visible, and shows the note on hover.
 */
export function RenderRatingControls({
  verdict,
  weight,
  onRate,
}: {
  verdict: Verdict | null;
  /** Names the render in the controls' labels, such as "0.8". */
  weight: string;
  onRate: (verdict: Verdict) => void;
}) {
  const rating = verdict?.rating ?? null;
  const feedback = verdict?.feedback ?? null;
  const [draft, setDraft] = useState(feedback ?? "");
  const [savedFrom, setSavedFrom] = useState(feedback);
  if (feedback !== savedFrom) {
    setSavedFrom(feedback);
    setDraft(feedback ?? "");
  }

  function saveNote() {
    const note = draft.trim() || null;
    if (note !== feedback) onRate({ rating, feedback: note });
  }

  const thumb = (value: 1 | -1) => {
    const on = rating === value;
    const Icon = value === 1 ? ThumbsUp : ThumbsDown;
    return (
      <button
        type="button"
        aria-pressed={on}
        aria-label={t(value === 1 ? "test.rate_up" : "test.rate_down", { weight })}
        // A second press on the same thumb takes it back.
        onClick={() => onRate({ rating: on ? null : value, feedback })}
        className={cn(
          "grid size-(--control-height) cursor-pointer place-items-center rounded-round border-0",
          "pointer-coarse:min-h-(--touch-target-min) pointer-coarse:min-w-(--touch-target-min)",
          on ? "bg-primary text-primary-foreground" : "bg-card text-foreground hover:bg-muted",
        )}
      >
        <Icon aria-hidden className="size-(--icon-size-sm)" />
      </button>
    );
  };

  const badge =
    rating !== null || feedback ? (
      <span
        className="absolute top-1 left-1 inline-flex h-[28px] min-w-[28px] items-center justify-center gap-1 rounded-full bg-card/90 px-1 text-foreground"
      >
        {rating === 1 ? <ThumbsUp aria-hidden className="size-(--icon-size-sm)" /> : null}
        {rating === -1 ? <ThumbsDown aria-hidden className="size-(--icon-size-sm)" /> : null}
        {feedback ? <span aria-hidden className="text-caption">…</span> : null}
      </span>
    ) : null;

  return (
    <>
      {badge && feedback ? (
        <Tooltip content={feedback}>
          {/* A button so a keyboard can reach the note too; pressing it does nothing else. */}
          <button type="button" aria-label={feedback} className="pointer-events-auto cursor-default border-0 bg-transparent p-[0px]">
            {badge}
          </button>
        </Tooltip>
      ) : (
        <span className="pointer-events-none">{badge}</span>
      )}
      <div
        className={cn(
          "pointer-events-none absolute inset-[0px] grid content-center justify-items-center gap-2 rounded-control bg-scrim p-2 opacity-0 transition-opacity duration-(--duration-fast) ease-standard",
          "group-hover/tile:opacity-100 group-focus-within/tile:opacity-100",
          "pointer-coarse:pointer-events-auto pointer-coarse:static pointer-coarse:bg-transparent pointer-coarse:p-[0px] pointer-coarse:opacity-100",
        )}
      >
        <div className="pointer-events-auto flex gap-2">
          {thumb(1)}
          {thumb(-1)}
        </div>
        <input
          type="text"
          aria-label={t("test.feedback_label", { weight })}
          placeholder={t("test.feedback_placeholder")}
          maxLength={FEEDBACK_MAX_LENGTH}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={saveNote}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
          className="pointer-events-auto h-(--control-height-sm) w-full min-w-[0px] rounded-control border border-border bg-card px-2 text-caption text-foreground"
        />
      </div>
    </>
  );
}
