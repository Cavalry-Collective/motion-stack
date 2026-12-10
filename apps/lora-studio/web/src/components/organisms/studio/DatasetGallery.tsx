import { Badge } from "@/components/atoms/Badge";
import { Tile, TileGrid, tileTone } from "@/components/molecules/Tile";
import { t } from "@/i18n";
import { cn } from "@/lib/cn";

import { BAND_RATIO, BAND_TITLE_KEY, captionFor, groupSlotsByBand } from "../wizard/composition-model";
import { PlanFigure } from "../wizard/PlanFigure";
import type { GalleryEntry } from "./dataset-stage-model";
import { captionParts, displayLabel, isWaiting } from "./dataset-stage-model";
import type { DatasetPhase } from "./stage-model";

const REFERENCE_SLOT_ID = "R01";

/**
 * The Dataset stage's one gallery (design/studio-redesign.html `.bands`). Every phase
 * draws the same tiles in the same places, so the creator never reorients: a planned
 * figure in Compose, its instruction under it in Instructions, the render filling in
 * while Generating, and the caption under it in Review. A composed plan keeps its three
 * bands; an axis plan or an uploaded dataset is one grid.
 */
export function DatasetGallery({
  entries,
  phase,
  composed,
  triggerWord,
  showCaptions,
  busyKeys,
  selectedKey,
  onSelect,
}: {
  entries: GalleryEntry[];
  phase: DatasetPhase;
  composed: boolean;
  triggerWord: string | null;
  showCaptions: boolean;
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
      triggerWord={triggerWord}
      showCaptions={showCaptions}
      busy={busyKeys.has(entry.key)}
      selected={entry.key === selectedKey}
      onSelect={() => onSelect(entry.key)}
      transitionName={transitionName}
    />
  );
  const size = phase === "compose" ? "xs" : "md";

  if (!composed) {
    return <TileGrid size={size}>{entries.map((entry, index) => tile(entry, index))}</TileGrid>;
  }

  const bySlotId = new Map(entries.filter((entry) => entry.slot).map((entry) => [entry.slot!.slotId, entry] as const));
  const unbanded = entries.filter((entry) => !entry.slot?.band);
  return (
    // Each band's label sits beside its row, so all three rows fit in view while the
    // slider moves tiles between them (PlanGallery).
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-[auto_minmax(0,1fr)]">
      {groupSlotsByBand(entries.flatMap((entry) => (entry.slot ? [entry.slot] : []))).map((group) => (
        <section
          key={group.band}
          aria-label={t(BAND_TITLE_KEY[group.band])}
          className="grid grid-cols-subgrid gap-2 sm:col-span-2 sm:gap-4"
        >
          <div className="flex items-baseline gap-2 sm:flex-col sm:gap-0 sm:pt-1">
            <h3 className="m-0 font-mono text-caption font-medium tracking-caps text-muted-foreground uppercase">
              {t(BAND_TITLE_KEY[group.band])}
            </h3>
            {phase === "compose" ? (
              <span className="text-caption text-muted-foreground tabular-nums">{group.slots.length}</span>
            ) : null}
          </div>
          <TileGrid size={size}>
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
          <TileGrid size={size}>{unbanded.map((entry) => tile(entry, entries.indexOf(entry)))}</TileGrid>
        </div>
      ) : null}
    </div>
  );
}

function GalleryTile({
  entry,
  index,
  phase,
  triggerWord,
  showCaptions,
  busy,
  selected,
  onSelect,
  transitionName,
}: {
  entry: GalleryEntry;
  index: number;
  phase: DatasetPhase;
  triggerWord: string | null;
  showCaptions: boolean;
  busy: boolean;
  selected: boolean;
  onSelect: () => void;
  transitionName?: string;
}) {
  const { slot, item } = entry;
  // Generating adds the reference photo to the set unedited, under its own id and no plan slot.
  const reference = !slot && item?.slotId === REFERENCE_SLOT_ID;
  const label = reference
    ? t("dataset.reference_name")
    : slot
      ? slot.band
        ? captionFor(slot)
        : slot.label
      : (item?.label ?? String(index + 1).padStart(2, "0"));
  const rendered = phase === "generating" || phase === "review";
  const imageUrl = rendered ? (item?.thumbnailUrl ?? item?.url ?? null) : null;
  const waiting = rendered && (!item || isWaiting(item));
  const failed = rendered && item?.status === "failed" && !item.url;
  const edited = slot?.handEdited || slot?.tuned;
  const caption = item?.caption ? captionParts(item.caption, triggerWord) : null;

  const below =
    phase === "instructions" && slot?.instruction ? (
      <p className="m-0 line-clamp-4 text-caption text-foreground">{slot.instruction}</p>
    ) : phase === "review" && showCaptions && caption ? (
      <p className="m-0 line-clamp-3 text-caption text-foreground">
        {caption.trigger ? <span className="font-mono text-muted-foreground">{caption.trigger}, </span> : null}
        {caption.text}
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
          <span className="font-medium text-destructive">{t("dataset.status_failed")}</span>
        ) : waiting && phase === "generating" ? (
          <span className="font-medium">{t("dataset.status_waiting")}</span>
        ) : null
      }
      selected={selected}
      onSelect={onSelect}
      selectLabel={t("dataset.tile_open", { label })}
      transitionName={transitionName}
      meta={
        <>
          {/* The id on its own line and the label held to two, so every tile's caption
              starts at the same height whatever its label's length. */}
          {slot ? (
            <span className="flex min-h-4 basis-full items-center gap-1">
              <span className="font-mono">{slot.slotId}</span>
              {edited ? <Badge intent="info">{t("dataset.edited")}</Badge> : null}
            </span>
          ) : reference ? (
            <span className="flex min-h-4 basis-full items-center gap-1">
              <span className="font-mono">{REFERENCE_SLOT_ID}</span>
              <Badge intent="info">{t("dataset.reference_badge")}</Badge>
            </span>
          ) : null}
          <span
            title={reference ? undefined : label}
            className={cn("line-clamp-2 min-h-[2lh] min-w-0 basis-full", (slot || reference) && "text-muted-foreground")}
          >
            {reference ? t("dataset.reference_note") : displayLabel(label)}
          </span>
        </>
      }
      below={below}
    />
  );
}
