import { X } from "lucide-react";

import { Badge } from "@/components/atoms/Badge";
import { Tile, TileGrid } from "@/components/molecules/Tile";
import { t } from "@/i18n";
import { cn } from "@/lib/cn";
import type { PlanSlot } from "@/services/workflows";

import { BAND_RATIO, BAND_TITLE_KEY, captionFor, groupSlotsByBand } from "./composition-model";
import { PlanFigure } from "./PlanFigure";

/**
 * The gallery every Plan mini-step shares: the planned images in their three bands,
 * each a placeholder figure with its caption. Only the controls around it change from
 * step to step, so the operator never reorients (specs/009-plan-composition).
 *
 * Built on the review grid's own Tile, so Images reads as the same wall of tiles once
 * renders replace the figures.
 */
export function PlanGallery({
  slots,
  selectedId,
  onSelect,
  onRemove,
  disabled = false,
  tileState,
  size = "sm",
  showInstructions = false,
}: {
  slots: PlanSlot[];
  selectedId: string | null;
  onSelect: (slotId: string) => void;
  /** Present on steps where a planned image can be dropped. */
  onRemove?: (slotId: string) => void;
  disabled?: boolean;
  /** A per-tile state the step wants shown over the figure (queued, done). */
  tileState?: (slot: PlanSlot) => { busy?: boolean; statusOverlay?: string; dimmed?: boolean } | null;
  /** `xs` fits the whole plan in view; `md` leaves room for text under each tile. */
  size?: "xs" | "sm" | "md";
  /**
   * Each tile carries its instruction under the caption. The Instructions step's reason
   * to exist is that text, so it is on the tile rather than behind a click.
   */
  showInstructions?: boolean;
}) {
  return (
    // Each band's label sits beside its row, not above it: the three rows have to fit
    // in view together while the slider moves tiles between them, and a heading line
    // per band was the height that pushed the last row off screen. One grid with the
    // bands as subgrids, so the label column is the same width on every row.
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-[auto_minmax(0,1fr)]">
      {groupSlotsByBand(slots).map((group) => (
        <section
          key={group.band}
          aria-label={t(BAND_TITLE_KEY[group.band])}
          className="grid grid-cols-subgrid gap-2 sm:col-span-2 sm:gap-4"
        >
          <div className="flex items-baseline gap-2 sm:flex-col sm:gap-0 sm:pt-1">
            <h3 className="m-0 font-mono text-caption font-medium tracking-caps text-muted-foreground uppercase">
              {t(BAND_TITLE_KEY[group.band])}
            </h3>
            <span className="text-caption text-muted-foreground tabular-nums">{group.slots.length}</span>
          </div>
          <TileGrid size={size}>
            {group.slots.map((slot, position) => {
              const caption = captionFor(slot);
              const state = tileState?.(slot) ?? null;
              const selected = slot.slotId === selectedId;
              return (
                <Tile
                  key={slot.slotId}
                  imageAlt={caption}
                  ratio={BAND_RATIO[group.band]}
                  tone={slot.tuned ? "plain" : "empty"}
                  artwork={
                    slot.band && slot.attributes ? (
                      <PlanFigure band={slot.band} attributes={slot.attributes} label={caption} />
                    ) : null
                  }
                  busy={state?.busy}
                  statusOverlay={state?.statusOverlay}
                  selected={selected}
                  onSelect={disabled ? undefined : () => onSelect(slot.slotId)}
                  selectLabel={t("composition.tile_select", { slot: slot.slotId })}
                  // Named by place, not slot id: ids renumber when a band grows, and a
                  // tile that only changed number should stay put while the new one fades in.
                  transitionName={`plan-${group.band}-${position}`}
                  overlay={
                    onRemove && !disabled ? (
                      <button
                        type="button"
                        aria-label={t("composition.tile_remove", { slot: slot.slotId })}
                        onClick={() => onRemove(slot.slotId)}
                        className={cn(
                          "grid size-(--icon-size-md) cursor-pointer place-items-center rounded-1 border border-border bg-card text-muted-foreground",
                          "opacity-0 transition-opacity duration-fast ease-standard group-hover:opacity-100 group-focus-within:opacity-100",
                          "hover:border-destructive-border hover:text-destructive",
                        )}
                      >
                        <X className="size-(--icon-size-xs)" aria-hidden />
                      </button>
                    ) : null
                  }
                  meta={
                    <>
                      <span className="font-mono">{slot.slotId}</span>
                      <span className="min-w-0">{caption}</span>
                      {slot.tuned ? <Badge intent="info">{t("composition.tile_edited")}</Badge> : null}
                      {slot.handEdited ? <Badge intent="info">{t("plan.slot_hand_edited")}</Badge> : null}
                      {slot.skipped ? <Badge>{t("plan.slot_skipped")}</Badge> : null}
                    </>
                  }
                  below={
                    showInstructions && slot.instruction ? (
                      <p className="m-0 line-clamp-4 text-caption text-foreground">{slot.instruction}</p>
                    ) : null
                  }
                  className={cn(state?.dimmed && "opacity-55", slot.skipped && "opacity-55")}
                />
              );
            })}
          </TileGrid>
        </section>
      ))}
    </div>
  );
}
