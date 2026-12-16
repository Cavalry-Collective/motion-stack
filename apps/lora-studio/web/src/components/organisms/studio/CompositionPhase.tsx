import { Lock } from "lucide-react";
import type { ReactNode } from "react";

import { Badge } from "@/components/atoms/Badge";
import { Chip } from "@/components/atoms/Chip";
import { t } from "@/i18n";
import type { PlanAxis } from "@/services/workflows";

import type { CatalogAxis } from "../wizard/plan-model";

/**
 * The Compose bar (design/studio-redesign.html `.compose`): what varies across the
 * dataset. A character follows one researched shot mix for its effort, so the bar only
 * says how the set is split; every other type picks values on its coverage axes. Once
 * images exist the composition is fixed, and the bar says so rather than erroring.
 */
export function CompositionPhase({
  mix,
  catalog,
  axes,
  onAxes,
  locked,
  clothing,
}: {
  /** A character's planned images per framing; null for a type planned by axes. */
  mix: { close: number; bust: number; body: number } | null;
  catalog: CatalogAxis[];
  axes: PlanAxis[];
  onAxes: (axes: PlanAxis[]) => void;
  locked: boolean;
  /** What a character's images wear, decided beside the rest of what the set covers. */
  clothing?: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="flex items-center gap-2 text-200 font-medium">
          {t("dataset.composition")}
          {locked ? (
            <Badge>
              <Lock aria-hidden className="size-(--icon-size-xs)" />
              {t("dataset.locked")}
            </Badge>
          ) : null}
        </span>
        {mix ? <span className="text-200 text-muted-foreground tabular-nums">{t("dataset.mix_summary", mix)}</span> : null}
      </div>
      {mix ? null : <AxisPicker catalog={catalog} axes={axes} onAxes={onAxes} disabled={locked} />}
      {clothing}
    </div>
  );
}

/**
 * One row per coverage axis, recommended first, with its values as chips. An axis takes
 * part in the plan while any of its values is chosen; the image count is the product.
 */
function AxisPicker({
  catalog,
  axes,
  onAxes,
  disabled,
}: {
  catalog: CatalogAxis[];
  axes: PlanAxis[];
  onAxes: (axes: PlanAxis[]) => void;
  disabled: boolean;
}) {
  const chosen = new Map(axes.map((axis) => [axis.name, new Set(axis.values)] as const));

  function toggle(axisName: string, value: string) {
    const values = new Set(chosen.get(axisName) ?? []);
    if (values.has(value)) values.delete(value);
    else values.add(value);
    // Rebuilt in catalogue order, so slot labels read the same however values were picked.
    const next = catalog.flatMap((axis) => {
      const picked = axis.name === axisName ? values : chosen.get(axis.name);
      const ordered = axis.values.filter((candidate) => picked?.has(candidate));
      return ordered.length > 0 ? [{ name: axis.name, values: ordered }] : [];
    });
    onAxes(next);
  }

  return (
    <div className="grid gap-2">
      {catalog.map((axis) => (
        <div key={axis.name} className="grid gap-1 sm:grid-cols-[var(--table-col-md)_minmax(0,1fr)] sm:items-baseline">
          <span className="text-caption text-muted-foreground">{axis.name}</span>
          <div role="group" aria-label={t("dataset.axis_values", { axis: axis.name })} className="flex flex-wrap gap-1">
            {axis.values.map((value) => (
              <Chip
                key={value}
                pressed={chosen.get(axis.name)?.has(value) ?? false}
                disabled={disabled}
                onClick={() => toggle(axis.name, value)}
              >
                {value}
              </Chip>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
