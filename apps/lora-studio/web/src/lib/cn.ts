import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/**
 * The one class-composition helper (stacks/vercel-csr/frontend.md "UI bindings").
 * tailwind-merge resolves conflicts so a caller's `className` always wins over a
 * variant's default instead of depending on stylesheet order.
 *
 * It has to be taught this project's scales: the design tokens replace Tailwind's
 * stock `text-*` and `shadow-*` values, and anything tailwind-merge doesn't recognise
 * as a size falls into the *colour* group — which silently deleted `text-caption`
 * whenever it met `text-destructive` in the same component (observed: 12px error copy
 * rendering at 16px). Adding the scales here fixes it once for every component.
 */
const FONT_SIZES = ["100", "200", "300", "400", "500", "600", "body", "caption"];
const SHADOWS = ["1", "2", "3"];

const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      "font-size": [{ text: FONT_SIZES }],
      shadow: [{ shadow: SHADOWS }],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
