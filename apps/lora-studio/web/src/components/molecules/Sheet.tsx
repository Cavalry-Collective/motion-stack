import * as Dialog from "@radix-ui/react-dialog";
import type { ReactNode } from "react";

import { scrimClassName } from "@/components/molecules/Dialog";

/**
 * A modal sheet that rises from the bottom of a phone screen: the narrow-screen form of
 * a side `Panel`. A panel placed under a long grid opens far below where the user tapped;
 * a sheet opens over the grid and leaves the user's place under the scrim.
 *
 * Radix Dialog owns the focus trap, Escape, the backdrop tap and the focus return to the
 * control that opened it. The parts mirror `Panel` (actions at the top right, media, then
 * the heading) so one drawer can render as either.
 */
export function Sheet({
  open = true,
  title,
  actions,
  media,
  children,
  footer,
  onClose,
  onEscapeKeyDown,
}: {
  /**
   * False closes it with its drop. Keep the sheet mounted while it closes: Radix plays
   * the closing animation before removing the content, which an unmount would cut off.
   */
  open?: boolean;
  title: ReactNode;
  actions?: ReactNode;
  media?: ReactNode;
  children: ReactNode;
  /** The last column of the sheet. The picture and title stay put, and this sits under the scrolling form. */
  footer?: ReactNode;
  /** Escape, a tap on the backdrop, or the platform's dismiss gesture. */
  onClose: () => void;
  /** Call `event.preventDefault()` to keep the sheet open, e.g. while a text field owns Escape. */
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
}) {
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={scrimClassName} />
        <Dialog.Content
          aria-describedby={undefined}
          onEscapeKeyDown={onEscapeKeyDown}
          className={[
            "fixed right-[0px] bottom-[0px] left-[0px] z-modal max-h-[85dvh] gap-3",
            footer ? "flex flex-col overflow-hidden" : "grid overflow-y-auto",
            "rounded-t-3 border border-border bg-card p-(--box-padding-lg) shadow-3",
            // It rises from the bottom edge and drops back on close.
            "data-[state=open]:animate-sheet-in data-[state=closed]:animate-sheet-out motion-reduce:animate-none",
          ].join(" ")}
        >
          <div aria-hidden className="mx-auto h-1 w-(--spacing-5) shrink-0 rounded-round bg-border-strong" />
          {footer ? (
            // The close control shares the picture's row. Its own row pushed Refine under
            // the action bar on a phone once the change field carried its hint.
            <div className="relative shrink-0">
              {actions ? (
                <div className="absolute top-(--spacing-2) right-(--spacing-2) z-1 flex gap-2 [&>*]:bg-card [&>*]:shadow-1">
                  {actions}
                </div>
              ) : null}
              {media}
            </div>
          ) : (
            <>
              {actions ? <div className="flex justify-end gap-2">{actions}</div> : null}
              {media}
            </>
          )}
          <Dialog.Title className="m-0 shrink-0 font-display text-300 leading-tight font-bold tracking-tight">
            {title}
          </Dialog.Title>
          {footer ? <div className="min-h-0 flex-1 overflow-y-auto">{children}</div> : children}
          {footer}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
