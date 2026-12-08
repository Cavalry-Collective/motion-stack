import type { PlanBand, SlotAttributes } from "@/services/workflows";
import { cn } from "@/lib/cn";

import {
  FACE_AT,
  FIGURE_HEAD,
  FIGURE_PARTS,
  FIGURE_SPRITE,
  HAIR_AT,
  figureFor,
} from "./composition-model";

/**
 * The placeholder standing in for a planned image: an Open Peeps figure composed from
 * the slot's attributes — pose picks the body, expression the face, a right-facing
 * viewpoint mirrors it. The parts come from one external sprite through `<use>`, so the
 * art is fetched once per page and recoloured by the `--figure-*` tokens, which inherit
 * into the use element's shadow tree.
 */
export function PlanFigure({
  band,
  attributes,
  label,
  className,
}: {
  band: PlanBand;
  attributes: SlotAttributes;
  /** The accessible name; the tile's caption says the same in words. */
  label: string;
  className?: string;
}) {
  const figure = figureFor(band, attributes);
  const body = FIGURE_PARTS[figure.body];
  const head = FIGURE_PARTS[FIGURE_HEAD];
  const face = FIGURE_PARTS[figure.face];
  const parts = (
    <>
      <use href={`${FIGURE_SPRITE}#${figure.body}`} width={body.w} height={body.h} />
      <g transform={`translate(${body.headShift ?? 0} 0)`}>
        <use href={`${FIGURE_SPRITE}#${FIGURE_HEAD}`} x={HAIR_AT.x} y={HAIR_AT.y} width={head.w} height={head.h} />
        <use href={`${FIGURE_SPRITE}#${figure.face}`} x={FACE_AT.x} y={FACE_AT.y} width={face.w} height={face.h} />
      </g>
    </>
  );

  return (
    <svg
      viewBox={figure.crop}
      role="img"
      aria-label={label}
      data-figure-body={figure.body}
      data-figure-face={figure.face}
      data-figure-mirrored={figure.mirrored || undefined}
      className={cn("block h-full w-full", className)}
    >
      {figure.mirrored ? <g transform={`matrix(-1 0 0 1 ${body.w} 0)`}>{parts}</g> : parts}
    </svg>
  );
}
