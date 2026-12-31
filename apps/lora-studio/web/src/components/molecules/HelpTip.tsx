import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { Tooltip } from "@/components/atoms/Tooltip";
import { cn } from "@/lib/cn";

/**
 * The ? beside a label. Field uses it, and so does the training summary: one mark,
 * so help does not grow a second shape. A tap toggles it, because a tooltip opens
 * on hover and focus only, and a phone has neither.
 *
 * The words are also in the accessibility tree. A tooltip exists only while it is
 * open, so it cannot be the only copy.
 */
export function HelpTip({ content, label }: { content: ReactNode; label: string }) {
  const helpId = useId();
  const [open, setOpen] = useState(false);
  const openAtPress = useRef<boolean | null>(null);

  return (
    <>
      <Tooltip content={content} side="right" align="start" open={open} onOpenChange={setOpen}>
        <button
          type="button"
          aria-label={label}
          aria-describedby={helpId}
          onPointerDown={() => {
            openAtPress.current = open;
          }}
          onClick={(event) => {
            // Stops Radix's own close-on-click, which would undo the toggle.
            event.preventDefault();
            const wasOpen = openAtPress.current ?? open;
            openAtPress.current = null;
            setOpen(!wasOpen);
          }}
          className={cn(
            "relative grid size-(--icon-size-md) flex-none place-items-center rounded-round border border-border",
            // A 44 px hit area on touch, without changing how the 20 px mark looks.
            "pointer-coarse:after:absolute pointer-coarse:after:inset-[calc((var(--icon-size-md)-var(--touch-target-min))/2)] pointer-coarse:after:content-['']",
            "font-mono text-caption leading-none text-muted-foreground",
            "transition-colors duration-fast ease-standard hover:border-border-strong hover:text-foreground active:bg-muted",
          )}
        >
          ?
        </button>
      </Tooltip>
      <span id={helpId} className="sr-only">
        {content}
      </span>
    </>
  );
}
