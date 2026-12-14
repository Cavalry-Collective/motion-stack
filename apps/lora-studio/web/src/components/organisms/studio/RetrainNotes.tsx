import { Card } from "@/components/atoms/Card";
import { SectionHead } from "@/components/molecules/SectionHead";
import { t } from "@/i18n";

import { usePreviews } from "../wizard/use-previews";

/**
 * What the creator said about the last renders on Review: each thumbs-down and each note,
 * beside its image. It is a record to read before training again; nothing here changes
 * the next run's settings.
 */
export function RetrainNotes({ workflowId }: { workflowId: string }) {
  const { batches } = usePreviews(workflowId);
  const notes = batches.flatMap((batch) =>
    batch.ratings
      .filter((rating) => rating.rating === -1 || rating.feedback)
      .flatMap((rating) => {
        const render = batch.results?.renders?.find((each) => each.pathname === rating.pathname);
        return render ? [{ key: `${batch.id}|${rating.pathname}`, render, rating }] : [];
      }),
  );
  if (notes.length === 0) return null;

  return (
    <Card className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <SectionHead as="h2" title={t("train.notes_title")} />
      <ul className="m-[0px] grid list-none gap-2 p-[0px]">
        {notes.map(({ key, render, rating }) => (
          <li key={key} className="flex items-center gap-3">
            <img src={render.url} alt="" className="size-[48px] shrink-0 rounded-control bg-muted object-cover" />
            <span className="grid min-w-[0px] gap-[2px] text-200">
              <span className="text-caption text-muted-foreground tabular-nums">
                {render.lora_weight === undefined || render.lora_weight === null
                  ? null
                  : t("test.weight_column", { weight: render.lora_weight.toFixed(1) })}
                {rating.rating === -1 ? ` · ${t("train.notes_down")}` : null}
              </span>
              {rating.feedback ? <span className="[overflow-wrap:anywhere]">{rating.feedback}</span> : null}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
