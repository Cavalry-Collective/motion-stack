import { Lock } from "lucide-react";
import type { ReactNode } from "react";

import { Badge } from "@/components/atoms/Badge";
import { Button } from "@/components/atoms/Button";
import { Chip } from "@/components/atoms/Chip";
import { Slider } from "@/components/atoms/Slider";
import { SegmentedControl } from "@/components/molecules/SegmentedControl";
import { t, tCount } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { DATASET_SIZES } from "@/services/workflows";
import type { DatasetSize, PlanAxis } from "@/services/workflows";

import type { CatalogAxis } from "../wizard/plan-model";

const SIZE_LABEL_KEY: Record<DatasetSize, MessageKey> = {
  standard: "composition.size_standard",
  max: "composition.size_max",
};

/**
 * The Compose bar (design/studio-redesign.html `.compose`): what varies across the
 * dataset. Character moves one face-to-body control; every other type picks values on
 * its coverage axes (FR-010). Once images exist the composition is fixed, and the bar
 * says so rather than erroring (FR-016).
 */
export function CompositionPhase({
  composed,
  focus,
  onFocus,
  size,
  onSize,
  catalog,
  axes,
  onAxes,
  imageCount,
  locked,
  advancedOpen,
  onToggleAdvanced,
  clothing,
}: {
  composed: boolean;
  focus: number;
  onFocus: (focus: number) => void;
  size: DatasetSize;
  onSize: (size: DatasetSize) => void;
  catalog: CatalogAxis[];
  axes: PlanAxis[];
  onAxes: (axes: PlanAxis[]) => void;
  /** Null while the first plan is still being composed, so no count is claimed. */
  imageCount: number | null;
  locked: boolean;
  advancedOpen: boolean;
  onToggleAdvanced: () => void;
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
        {composed ? (
          <SegmentedControl
            label={t("composition.size_label")}
            options={DATASET_SIZES.map((candidate) => ({ value: candidate, label: t(SIZE_LABEL_KEY[candidate]) }))}
            value={size}
            disabled={locked}
            onValueChange={onSize}
          />
        ) : null}
        {composed ? (
          <Slider
            min={0}
            max={100}
            step={1}
            value={focus}
            disabled={locked}
            onValueChange={onFocus}
            aria-label={t("composition.focus_label")}
            ticks={[t("composition.focus_face"), t("composition.focus_balanced"), t("composition.focus_body")]}
            className="w-(--drawer-width) max-w-full"
          />
        ) : null}
        <span className="ml-auto flex items-center gap-3 text-200">
          {imageCount === null ? null : <span className="tabular-nums">{tCount("dataset.image_count", imageCount)}</span>}
          <Button variant="ghost" size="sm" aria-expanded={advancedOpen} onClick={onToggleAdvanced}>
            {t("dataset.advanced")}
          </Button>
        </span>
      </div>
      {composed ? null : <AxisPicker catalog={catalog} axes={axes} onAxes={onAxes} disabled={locked} />}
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
