import { useState } from "react";
import type { CSSProperties, ReactNode } from "react";

import { StatusPill } from "@/components/atoms/StatusPill";
import { Thumb } from "@/components/atoms/Thumb";
import type { ThumbProps } from "@/components/atoms/Thumb";
import { cn } from "@/lib/cn";

/**
 * The image-tile grid every gallery screen uses (design/app.css `.tile-grid` /
 * `.item-tile`): a square thumb, a meta line, and an optional third line for a
 * progress bar or an error. Generic on purpose — it carries no dataset vocabulary,
 * so it stays a molecule (apps/lora-studio/web/CLAUDE.md "No feature-specific atoms or
 * molecules").
 */
export function TileGrid({
  size = "md",
  className,
  children,
}: {
  size?: "md" | "sm" | "xs";
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "grid gap-3",
        // `xs` is for a wall the user needs to see whole — a plan's every image at once
        // while a slider redistributes them — not for judging a render.
        size === "xs"
          ? "grid-cols-[repeat(auto-fill,minmax(min(5rem,100%),1fr))]"
          : size === "sm"
            ? "grid-cols-[repeat(auto-fill,minmax(min(7rem,100%),1fr))]"
            : "grid-cols-[repeat(auto-fill,minmax(min(var(--tile-min),100%),1fr))]",
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * Covers the Thumb frame edge to edge. `h-full w-full` and not `inset-0`: the app's
 * spacing scale has no `0` step, so Tailwind emits no `inset-0` rule at all and every
 * `absolute inset-0` in this repo is inert (its elements land at their static position).
 * An absolutely-positioned child of Thumb's single-cell grid takes that cell as its
 * static-position rectangle, so full width and height lands it on the frame exactly.
 */
const FILLS_FRAME = "absolute h-full w-full";

const TONES = ["a", "b", "c"] as const;

/**
 * Images that land together are set into place one after another. Tiles whose images
 * load within one window share a batch and take the next place in it; the cap keeps a
 * large grid from trailing on for seconds.
 */
const REVEAL_BATCH_WINDOW_MS = 120;
const REVEAL_MAX_STAGGER_STEPS = 8;
const revealBatch = { startedAt: Number.NEGATIVE_INFINITY, size: 0 };

function nextRevealOrder(): number {
  const now = performance.now();
  if (now - revealBatch.startedAt > REVEAL_BATCH_WINDOW_MS) {
    revealBatch.startedAt = now;
    revealBatch.size = 0;
  }
  return Math.min(revealBatch.size++, REVEAL_MAX_STAGGER_STEPS - 1);
}

/**
 * An image arriving while the tile is on screen. `order` is set once the image has
 * loaded, and the waiting layer stays over the frame until the image is in place.
 */
type Arrival = { heldBusy: boolean; order: number | null; settled: boolean };

/** Rotates the placeholder gradient so a grid of empty tiles doesn't look tiled. */
export function tileTone(index: number): NonNullable<ThumbProps["tone"]> {
  return TONES[index % TONES.length];
}

export type TileProps = {
  /** The rendered image; absent (or still generating) falls back to the placeholder. */
  imageUrl?: string | null;
  imageAlt: string;
  /**
   * The frame's proportions. Square by default — a review grid judges renders in one
   * shape — but a planned image can be shown in the frame it will be rendered in.
   */
  ratio?: ThumbProps["ratio"];
  /**
   * Drawn in the frame when there is no image yet: a figure standing in for a render
   * that does not exist. Sits under the busy scrim and the status overlay like an image.
   */
  artwork?: ReactNode;
  /** Short label drawn over the placeholder — a slot id, a sequence number. */
  placeholder?: ReactNode;
  tone?: ThumbProps["tone"];
  /**
   * `cover` crops to fill the square frame; `contain` letterboxes so the whole
   * image is visible in its own proportions — what a review grid needs, since a
   * cropped render can't be judged.
   */
  fit?: "cover" | "contain";
  /**
   * Work on this tile is in flight: the image it is replacing blurs behind a scrim,
   * and a band of light sweeps across the frame until the new render lands.
   */
  busy?: boolean;
  meta?: ReactNode;
  /** A progress bar or an error line under the meta row. */
  below?: ReactNode;
  /** An optional control displayed over the image frame (for example, download). */
  overlay?: ReactNode;
  /** A status message shown directly over the image while it is changing. */
  statusOverlay?: ReactNode;
  selected?: boolean;
  /** Makes the tile a button — the drawer-opening grids use it. */
  onSelect?: () => void;
  selectLabel?: string;
  /** An id for the tile's button, so a screen can move focus to it. */
  selectId?: string;
  /**
   * A `view-transition-name`, for a grid that re-lays its tiles inside
   * `document.startViewTransition`: a tile that keeps its name is animated to its new
   * place, one that loses it fades out. Unique on the page while the tile is shown.
   */
  transitionName?: string;
  /**
   * The tile mounts for an image that has just arrived, such as an upload that replaced
   * its pending tile, so it plays the arrival. Without it, only an image that appears
   * in a tile already on screen plays it; a list drawn from stored images stays still.
   */
  arrived?: boolean;
  /** The picture stays, but reads as set aside: gray, so it can be brought back. */
  muted?: boolean;
  className?: string;
};

export function Tile({
  imageUrl,
  imageAlt,
  ratio = "square",
  artwork,
  placeholder,
  tone,
  fit = "cover",
  busy = false,
  meta,
  below,
  overlay,
  statusOverlay,
  selected = false,
  onSelect,
  selectLabel,
  selectId,
  transitionName,
  arrived = false,
  muted = false,
  className,
}: TileProps) {
  const currentUrl = imageUrl || null;
  const [seenUrl, setSeenUrl] = useState(currentUrl);
  const [wasBusy, setWasBusy] = useState(busy);
  const [arrival, setArrival] = useState<Arrival | null>(
    arrived && currentUrl ? { heldBusy: false, order: null, settled: false } : null,
  );
  // An image that replaces a waiting tile while it is on screen is set into place. One
  // that only swaps for a newer version, or was there from the first paint, is not.
  if (currentUrl !== seenUrl) {
    setSeenUrl(currentUrl);
    setArrival(!seenUrl && currentUrl ? { heldBusy: wasBusy, order: null, settled: false } : null);
  }
  if (busy !== wasBusy) setWasBusy(busy);

  const holding = arrival !== null && !arrival.settled;
  const revealing = holding && arrival.order !== null;
  const revealStyle = revealing ? ({ "--tile-index": arrival?.order } as CSSProperties) : undefined;
  const markLoaded = () => {
    // Under reduced motion there is nothing to play, so the waiting layer goes at once.
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    setArrival((current) =>
      current && current.order === null ? { ...current, order: nextRevealOrder(), settled: still } : current,
    );
  };
  const settle = () => setArrival((current) => (current ? { ...current, settled: true } : current));

  // The tone gradient exists to keep a grid of placeholders from looking tiled. A
  // letterboxed image leaves it on show either side of the render, where it reads as
  // part of the image — so a contained render sits on the flat backdrop instead. An
  // arriving image keeps the gradient until it has settled, since it rises out of it.
  const letterboxed = fit === "contain" && Boolean(imageUrl) && !holding;

  const frame = (
    <Thumb
      ratio={ratio}
      tone={letterboxed ? "plain" : tone}
      // Both sit dead centre of the frame, so a slot showing its status doesn't also show
      // its number — the status is the one that says something the user doesn't know.
      caption={imageUrl || statusOverlay ? undefined : placeholder}
      className={cn(selected && "outline-2 outline-offset-2 outline-foreground")}
    >
      {imageUrl ? (
        <img
          src={imageUrl}
          alt={imageAlt}
          // A cached image can be complete before React attaches the load listener.
          ref={(image) => {
            if (holding && arrival?.order === null && image?.complete && image.naturalWidth > 0) markLoaded();
          }}
          onLoad={holding ? markLoaded : undefined}
          onError={holding ? markLoaded : undefined}
          // The image's drop is the longer of the two, so the arrival ends with it.
          onAnimationEnd={revealing ? settle : undefined}
          style={revealStyle}
          className={cn(
            FILLS_FRAME,
            "transition-[filter,scale] duration-(--duration-base) ease-standard",
            fit === "contain" ? "object-contain" : "object-cover",
            // Blurring the image being replaced is what makes the wait read as work on
            // *this* render rather than a tile that merely went dim. `scale-105` pushes
            // the blur's soft edge past the frame, which would otherwise show as a
            // translucent border inside it.
            busy && "scale-105 blur-sm",
            muted && "grayscale opacity-40",
            // Hidden until it has loaded, so it never paints half-decoded over the
            // placeholder; then it drops into the slot, in turn with its batch.
            holding && !revealing && "opacity-0",
            revealing &&
              "animate-tile-set [animation-delay:calc(var(--tile-index,0)*var(--stagger-step))] motion-reduce:animate-none",
          )}
        />
      ) : null}
      {/* The waiting layer stays over an arriving image until it has loaded, then fades
          as the image lands. Under reduced motion it goes at once. Its fade is shorter
          than the image's drop and holds at transparent until the drop ends. */}
      {imageUrl && holding ? (
        <span
          aria-hidden
          data-testid="tile-waiting-layer"
          style={revealStyle}
          className={cn(
            FILLS_FRAME,
            "z-1 grid place-items-center",
            revealing &&
              "animate-fade-out [animation-delay:calc(var(--tile-index,0)*var(--stagger-step))] motion-reduce:hidden",
          )}
        >
          {artwork ? <span className={cn(FILLS_FRAME, "grid")}>{artwork}</span> : null}
          {arrival?.heldBusy ? <span className={cn(FILLS_FRAME, "bg-scrim")} /> : null}
          {arrival?.heldBusy ? (
            <span
              className={cn(
                FILLS_FRAME,
                "animate-sweep bg-linear-[100deg,transparent_35%,var(--sweep),transparent_65%] motion-reduce:hidden",
              )}
            />
          ) : null}
          {placeholder && !artwork ? (
            <span className="relative rounded-1 border border-border bg-card px-2 py-1 font-mono">{placeholder}</span>
          ) : null}
        </span>
      ) : null}
      {!imageUrl && artwork ? <span className={cn(FILLS_FRAME, "grid")}>{artwork}</span> : null}
      {/* A scrim, not a Skeleton: the tile already has its image, so what needs showing
          is that work is happening to it — the guide puts progress on the thing itself
          rather than replacing known content with a placeholder. The old Skeleton here
          overrode its own fill to `bg-transparent`, so an empty box pulsed its opacity
          and nothing was ever visible. */}
      {busy ? <span aria-hidden className={cn(FILLS_FRAME, "bg-scrim")} /> : null}
      {/* The sweep carries the "still working" signal the scrim used to pulse for; Thumb's
          own overflow-hidden clips it at the frame edge. Under reduced motion it is dropped
          rather than frozen mid-pass — the status text over the tile still says what is
          happening. */}
      {busy ? (
        <span
          aria-hidden
          className={cn(
            FILLS_FRAME,
            "animate-sweep bg-linear-[100deg,transparent_35%,var(--sweep),transparent_65%] motion-reduce:hidden",
          )}
        />
      ) : null}
      {statusOverlay ? (
        <span
          className={cn(
            FILLS_FRAME,
            "pointer-events-none z-1 grid place-items-center px-2 text-center",
            !busy && "text-scrim-foreground drop-shadow-md",
          )}
        >
          {/* A settled tile ("Failed") sits on the plain frame and keeps its own colour. */}
          {busy ? <StatusPill>{statusOverlay}</StatusPill> : statusOverlay}
        </span>
      ) : null}
    </Thumb>
  );

  return (
    // Both width guards are load-bearing. `min-w-0`: a grid item defaults to
    // min-width:auto, so one long caption would widen its whole column. `grid-cols-1`
    // (a minmax(0,1fr) track): without it the tile's own auto track sizes to the
    // caption's min-content — a nowrap truncated line — and the tile's children
    // overflow it (observed: a 41 px page-wide overflow on Captions).
    <div
      className={cn("group relative grid min-w-0 grid-cols-1 content-start gap-1", className)}
      style={transitionName ? { viewTransitionName: transitionName } : undefined}
    >
      {onSelect ? (
        <button
          type="button"
          id={selectId}
          onClick={onSelect}
          aria-label={selectLabel ?? imageAlt}
          aria-current={selected || undefined}
          className="grid cursor-pointer rounded-1 text-left"
        >
          {frame}
        </button>
      ) : (
        frame
      )}
      {overlay ? <span className="absolute right-2 top-2 z-2">{overlay}</span> : null}
      {meta ? (
        <span className="flex min-h-4 min-w-0 flex-wrap items-center gap-1 text-caption text-muted-foreground">
          {meta}
        </span>
      ) : null}
      {below}
    </div>
  );
}
