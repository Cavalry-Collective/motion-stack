import { useState } from "react";
import type { CSSProperties } from "react";

import { cn } from "@/lib/cn";

/**
 * The Motion Stack mark's four pieces, in the order the studio's stages set them:
 * Subject the bottom bar, Dataset the middle one, Train the top one, and Publish the red
 * block. The red is the mark's own; nothing else in the stack is red.
 */
const PIECES = [
  { x: 6, y: 44, width: 52, block: false },
  { x: 6, y: 24, width: 52, block: false },
  { x: 6, y: 4, width: 40, block: false },
  { x: 46, y: 4, width: 12, block: true },
] as const;

export const STACK_PIECE_COUNT = PIECES.length;

/**
 * The mark, built up to `set` pieces; the rest draw as outlines so the shape still reads.
 * A piece that becomes set while the mark is on screen drops into place. One drawn
 * already set, on the first paint or a reload, does not, so a repeat visit stays still.
 * Decorative: whoever shows it says the count in words.
 */
export function StackMark({ set = STACK_PIECE_COUNT, className }: { set?: number; className?: string }) {
  const [shown, setShown] = useState(set);
  const [dropping, setDropping] = useState<{ from: number; to: number } | null>(null);
  if (set !== shown) {
    setShown(set);
    setDropping(set > shown ? { from: shown, to: set } : null);
  }

  return (
    <svg aria-hidden viewBox="0 0 64 64" className={cn("size-[1em] flex-none overflow-visible", className)}>
      {PIECES.map((piece, index) => {
        const isSet = index < set;
        const drops = dropping !== null && index >= dropping.from && index < dropping.to;
        return (
          <rect
            key={`${piece.x}-${piece.y}`}
            data-set={isSet || undefined}
            x={piece.x}
            y={piece.y}
            width={piece.width}
            height={16}
            className={cn(
              isSet
                ? piece.block
                  ? "fill-primary"
                  : "fill-current"
                : "fill-none stroke-border-strong [stroke-width:1.5px] [vector-effect:non-scaling-stroke]",
              drops && "animate-piece-set [transform-box:fill-box] motion-reduce:animate-none",
            )}
            // Pieces set by one change land in turn, bottom first.
            style={drops ? ({ animationDelay: `calc(${index - dropping.from} * var(--stagger-step))` } as CSSProperties) : undefined}
          />
        );
      })}
    </svg>
  );
}
