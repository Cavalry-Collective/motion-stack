import { useState } from "react";

import { ActionError } from "@/components/molecules/ActionError";
import { TileGrid } from "@/components/molecules/Tile";
import { t, tCount } from "@/i18n";
import { cn } from "@/lib/cn";
import { setListedRenders } from "@/services/preview";
import type { PreviewBatch } from "@/services/preview";

/**
 * The renders the listing can show, as a plain grid: tap one to put it on the listing or
 * take it off. Only the version that ships is offered, so a listing never shows another
 * version's images. With none picked, the listing shows them all.
 */
export function ListingImages({
  workflowId,
  batches,
  runId,
  shippedCheckpoint = null,
  onChanged,
}: {
  workflowId: string;
  batches: PreviewBatch[];
  /** The version that ships; null offers every version's renders. */
  runId: string | null;
  /** The shipped file's epoch, and whether it is an earlier checkpoint than the run's last. */
  shippedCheckpoint?: { epoch: number | null; earlier: boolean } | null;
  onChanged: () => void;
}) {
  const [overrides, setOverrides] = useState<ReadonlyMap<string, readonly string[]>>(new Map());
  const [failure, setFailure] = useState<{ cause: unknown; retry: () => void } | null>(null);

  const offered = batches.filter((batch) => batch.status === "succeeded" && (!runId || batch.request.run_id === runId));
  const listedOf = (batch: PreviewBatch) => overrides.get(batch.id) ?? batch.listed;
  // Only renders of the checkpoint that ships. A render with no epoch used its run's last.
  const ofShippedCheckpoint = (batch: PreviewBatch, epoch: number | undefined) => {
    if (!shippedCheckpoint) return true;
    const rendered = epoch ?? batch.request.epoch;
    return shippedCheckpoint.earlier ? rendered === shippedCheckpoint.epoch : rendered === undefined || rendered === shippedCheckpoint.epoch;
  };
  const images = offered.flatMap((batch) =>
    (batch.results?.renders ?? []).filter((render) => ofShippedCheckpoint(batch, render.epoch)).map((render) => ({ batch, render })),
  );
  const picked = offered.reduce((total, batch) => total + listedOf(batch).length, 0);

  async function toggle(batch: PreviewBatch, pathname: string) {
    const before = listedOf(batch);
    const next = before.includes(pathname) ? before.filter((listed) => listed !== pathname) : [...before, pathname];
    setFailure(null);
    setOverrides((current) => new Map(current).set(batch.id, next));
    try {
      await setListedRenders(workflowId, batch.id, next);
      onChanged();
    } catch (cause) {
      setOverrides((current) => new Map(current).set(batch.id, before));
      setFailure({ cause, retry: () => void toggle(batch, pathname) });
    }
  }

  if (images.length === 0) return <p className="m-[0px] text-200 text-muted-foreground">{t("publish.images_empty")}</p>;

  return (
    <div className="grid gap-2">
      <p aria-live="polite" className="m-[0px] text-caption text-muted-foreground">
        {picked > 0 ? tCount("publish.images_count", picked) : t("publish.images_hint")}
      </p>
      {failure ? <ActionError error={failure.cause} fallbackKey="publish.images_error" onRetry={failure.retry} /> : null}
      <TileGrid size="sm">
        {images.map(({ batch, render }, index) => {
          const on = listedOf(batch).includes(render.pathname);
          return (
            <button
              key={`${batch.id}-${render.pathname}`}
              type="button"
              aria-pressed={on}
              aria-label={t(on ? "publish.image_remove" : "publish.image_add", { index: index + 1 })}
              onClick={() => void toggle(batch, render.pathname)}
              className={cn(
                "relative block cursor-pointer overflow-hidden rounded-control border-0 bg-muted p-[0px] [outline-offset:-2px]",
                on ? "[outline:2px_solid_var(--primary)]" : "hover:[outline:2px_solid_var(--border)]",
              )}
            >
              <img src={render.url} alt="" className="block aspect-square w-full object-contain" />
              {on ? (
                <span
                  aria-hidden
                  className="absolute top-1 right-1 inline-flex h-[24px] min-w-[24px] items-center justify-center rounded-full bg-primary text-caption text-primary-foreground"
                >
                  ✓
                </span>
              ) : null}
            </button>
          );
        })}
      </TileGrid>
    </div>
  );
}
