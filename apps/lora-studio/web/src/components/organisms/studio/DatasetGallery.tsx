import { useId } from "react";
import { RefreshCw, Trash2, Undo2 } from "lucide-react";

import { Badge } from "@/components/atoms/Badge";
import { Button } from "@/components/atoms/Button";
import { Checkbox } from "@/components/atoms/Checkbox";
import { Tile, TileGrid, tileTone } from "@/components/molecules/Tile";
import { t } from "@/i18n";
import { cn } from "@/lib/cn";

import { BAND_RATIO, BAND_TITLE_KEY, captionFor, groupSlotsByBand } from "../wizard/composition-model";
import { PlanFigure } from "../wizard/PlanFigure";
import type { GalleryEntry } from "./dataset-stage-model";
import { displayLabel, formatScore, isStopped, isWaiting, likenessCheck } from "./dataset-stage-model";
import type { DatasetPhase } from "./stage-model";

/**
 * The Dataset stage's one gallery (design/studio-redesign.html `.bands`). Every phase
 * draws the same tiles in the same places, so the creator never reorients: a planned
 * figure in Compose, its instruction under it in Instructions, the render filling in
 * while Generating, and the image alone in Review. A composed plan keeps its three
 * bands; an axis plan or an uploaded dataset is one grid. The creator's own photo, which
 * Generate adds to the set unedited, is not a tile: the Review bar shows it.
 *
 * In Review each image carries a tick box and its own Regenerate and Remove. The two
 * buttons show on hover or focus with a mouse, and stay shown on a touch screen. A
 * removed image stays in place, gray, with Restore shown in place of those two. Under
 * each image the likeness check's score sits quietly; an image that drifted says so,
 * and keeps its buttons shown.
 */
export type ReviewTileActions = {
  selected: ReadonlySet<string>;
  onToggle: (key: string) => void;
  onRegenerate: (entry: GalleryEntry) => void;
  onRemove: (entry: GalleryEntry) => void;
  /** Item ids set aside. Their photo stays, gray, with Restore in place of Remove. */
  removed: ReadonlySet<string>;
  onRestore: (entry: GalleryEntry) => void;
  disabled: boolean;
};

/** The id of a tile's Open button, so focus can be handed to a tile from outside the gallery. */
export function tileOpenId(key: string): string {
  return `dataset-tile-${key}`;
}

export function DatasetGallery({
  entries,
  phase,
  composed,
  busyKeys,
  selectedKey,
  onSelect,
  review,
}: {
  entries: GalleryEntry[];
  phase: DatasetPhase;
  composed: boolean;
  /** Present in Review: the actions each image offers on its tile. */
  review?: ReviewTileActions;
  /** Tiles whose text or image is being written right now. */
  busyKeys: ReadonlySet<string>;
  selectedKey: string | null;
  onSelect: (key: string) => void;
}) {
  const tile = (entry: GalleryEntry, index: number, transitionName?: string) => (
    <GalleryTile
      key={entry.key}
      entry={entry}
      index={index}
      phase={phase}
      busy={busyKeys.has(entry.key)}
      selected={entry.key === selectedKey}
      onSelect={() => onSelect(entry.key)}
      transitionName={transitionName}
      review={review && entry.item ? review : undefined}
    />
  );

  if (!composed) {
    return <TileGrid size="md">{entries.map((entry, index) => tile(entry, index))}</TileGrid>;
  }

  const bySlotId = new Map(entries.filter((entry) => entry.slot).map((entry) => [entry.slot!.slotId, entry] as const));
  const unbanded = entries.filter((entry) => !entry.slot?.band);
  return (
    // Each band's label sits beside its row. Tiles keep one size in every phase, so the
    // grid does not jump when the plan moves on from Compose.
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-[auto_minmax(0,1fr)]">
      {groupSlotsByBand(entries.flatMap((entry) => (entry.slot ? [entry.slot] : []))).map((group) => (
        <section
          key={group.band}
          aria-label={t(BAND_TITLE_KEY[group.band])}
          className="grid grid-cols-subgrid gap-2 sm:col-span-2 sm:gap-4"
        >
          <div className="flex items-baseline gap-2 sm:flex-col sm:gap-0 sm:pt-1">
            <h3 className="m-0 text-caption font-medium tracking-caps text-muted-foreground uppercase">
              {t(BAND_TITLE_KEY[group.band])}
            </h3>
          </div>
          <TileGrid size="md">
            {group.slots.map((slot, position) =>
              // Named by place, not slot id: ids renumber when a band grows, and a tile that
              // only changed number should stay put while the new one fades in.
              tile(bySlotId.get(slot.slotId)!, entries.indexOf(bySlotId.get(slot.slotId)!), `plan-${group.band}-${position}`),
            )}
          </TileGrid>
        </section>
      ))}
      {unbanded.length > 0 ? (
        // In the tiles' column, under the band rows, so it lines up with their tiles.
        <div className="sm:col-start-2">
          <TileGrid size="md">{unbanded.map((entry) => tile(entry, entries.indexOf(entry)))}</TileGrid>
        </div>
      ) : null}
    </div>
  );
}

function GalleryTile({
  entry,
  index,
  phase,
  busy,
  selected,
  onSelect,
  transitionName,
  review,
}: {
  entry: GalleryEntry;
  index: number;
  phase: DatasetPhase;
  busy: boolean;
  selected: boolean;
  onSelect: () => void;
  transitionName?: string;
  review?: ReviewTileActions;
}) {
  const tickId = useId();
  const { slot, item } = entry;
  const label = slot ? (slot.band ? captionFor(slot) : slot.label) : (item?.label ?? String(index + 1).padStart(2, "0"));
  const rendered = phase === "generating" || phase === "review";
  const imageUrl = rendered ? (item?.thumbnailUrl ?? item?.url ?? null) : null;
  const waiting = rendered && (!item || isWaiting(item));
  const failed = rendered && item?.status === "failed" && !item.url;
  const edited = slot?.handEdited || slot?.tuned;
  const likeness = phase === "review" ? likenessCheck(item) : null;
  const drifted = likeness?.status === "drifted";
  const removed = Boolean(review && item && review.removed.has(item.id));

  const below =
    phase === "instructions" && slot?.instruction ? (
      <p className="m-0 line-clamp-4 text-200 leading-base text-foreground">{slot.instruction}</p>
    ) : likeness && likeness.status !== "unavailable" ? (
      <p className="m-0 flex flex-wrap items-center gap-1 text-caption text-muted-foreground tabular-nums">
        {drifted ? <Badge intent="warn">{t("dataset.drifted")}</Badge> : null}
        {t("dataset.likeness_score", { score: formatScore(likeness.likeness) })}
      </p>
    ) : null;

  return (
    <Tile
      imageUrl={imageUrl}
      imageAlt={label}
      ratio={slot?.band ? BAND_RATIO[slot.band] : "square"}
      tone={slot?.band ? "plain" : tileTone(index)}
      fit="contain"
      // The planned figure stands in until the render lands, except on a failed tile,
      // where the failure is the thing to read.
      artwork={!imageUrl && !failed && slot?.band && slot.attributes ? <PlanFigure band={slot.band} attributes={slot.attributes} label={label} /> : null}
      busy={busy || waiting}
      statusOverlay={
        failed ? (
          // The tile's quiet surface needs the stronger red to reach 4.5:1.
          <span className="font-medium text-destructive-strong">
            {t(isStopped(item ?? null) ? "dataset.status_stopped" : "dataset.status_failed")}
          </span>
        ) : waiting && phase === "generating" ? (
          <span className="font-medium">{t("dataset.status_waiting")}</span>
        ) : null
      }
      muted={removed}
      selected={selected}
      onSelect={onSelect}
      selectLabel={t("dataset.tile_open", { label })}
      selectId={tileOpenId(entry.key)}
      transitionName={transitionName}
      overlay={
        review ? (
          <span
            className={cn(
              "flex gap-1 transition-opacity duration-fast",
              removed || drifted ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100",
            )}
          >
            {removed ? null : (
              <Button
                size="sm"
                aria-label={t("dataset.tile_regenerate", { label })}
                title={t("dataset.regenerate")}
                disabled={review.disabled || busy}
                onClick={() => review.onRegenerate(entry)}
                className="w-(--control-height-sm) px-[0px]"
              >
                <RefreshCw aria-hidden className="size-(--icon-size-sm)" />
              </Button>
            )}
            <Button
              size="sm"
              aria-label={t(removed ? "dataset.tile_restore" : "dataset.tile_remove", { label })}
              title={t(removed ? "dataset.restore" : "dataset.remove")}
              disabled={review.disabled}
              onClick={() => (removed ? review.onRestore(entry) : review.onRemove(entry))}
              className="w-(--control-height-sm) px-[0px]"
            >
              {removed ? (
                <Undo2 aria-hidden className="size-(--icon-size-sm)" />
              ) : (
                <Trash2 aria-hidden className="size-(--icon-size-sm)" />
              )}
            </Button>
          </span>
        ) : undefined
      }
      meta={
        // The label held to one line, so every tile's caption starts at the same height.
        // The full label is in the title and the drawer.
        <span className="flex min-w-[0px] basis-full items-center gap-1">
          {review ? (
            <label
              htmlFor={tickId}
                            // The touch target centres the box, so it reaches back by its spare width to
              // keep the box level with the tile's edge and the likeness line.
              className="inline-grid flex-none cursor-pointer place-items-center pointer-coarse:-ml-[calc((var(--touch-target-min)-var(--icon-size-md))/2)] pointer-coarse:min-h-(--touch-target-min) pointer-coarse:min-w-(--touch-target-min)">
              <Checkbox
                id={tickId}
                aria-label={t("dataset.tile_select", { label })}
                checked={review.selected.has(entry.key)}
                onChange={() => review.onToggle(entry.key)}
                className="size-(--icon-size-sm) pointer-coarse:size-(--icon-size-md)"
              />
            </label>
          ) : null}
          {edited ? <Badge intent="info">{t("dataset.edited")}</Badge> : null}
          <span title={label} className={cn("line-clamp-1 min-w-[0px]", slot && "text-muted-foreground")}>
            {displayLabel(label)}
          </span>
        </span>
      }
      below={below}
    />
  );
}
