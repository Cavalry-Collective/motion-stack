import * as RadixDialog from "@radix-ui/react-dialog";
import { useRef } from "react";
import type { CSSProperties, FormEvent, ReactNode } from "react";

import { useConfirm } from "@/components/molecules/ConfirmDialog";
import { t } from "@/i18n";
import { cn } from "@/lib/cn";

/**
 * A centred modal that asks for input before an action runs, styled as ConfirmDialog.
 * Radix Dialog owns the focus trap, Escape, the backdrop click and the focus return to
 * the control that opened it. The body is a form, so the submit button in `actions`
 * runs `onSubmit` and the first field takes focus on open, rather than a help tip whose
 * tooltip would cover the title.
 *
 * A dialog taller than the screen scrolls as a whole; on a phone its actions stay
 * pinned at its foot, so the submit button is always in reach.
 */
export type DialogProps = {
  open: boolean;
  /** Escape, a backdrop click, or a Cancel wrapped in `DialogClose`. */
  onClose: () => void;
  /** Return false when the form refuses what was typed, so the dialog does not count it as sent. */
  onSubmit: () => void | boolean;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  /** Cancel first and the submit button last, in the order ConfirmDialog uses. */
  actions: ReactNode;
  /**
   * Where focus goes on close when the control that opened the dialog is gone, as a menu
   * item is. `submitted` says whether the form was sent, so a caller can pick the control
   * that now shows the work. Returning nothing keeps Radix's own focus return.
   */
  returnFocusTo?: (submitted: boolean) => HTMLElement | null | undefined;
  /**
   * Something was typed. Escape, a backdrop click or Cancel then asks before the work
   * is thrown away, and the dialog stays open on "Keep editing".
   */
  dirty?: boolean;
  /** The question that asks, when the generic "Discard your changes?" is too vague. */
  discardTitle?: ReactNode;
};

/** The fields that take focus on open: the first one the user can type or choose in. */
const FIRST_FIELD_SELECTOR =
  "input:not([type=hidden]):not([type=radio]):not([type=checkbox]):not(:disabled), select:not(:disabled), textarea:not(:disabled)";

/** The dimmed page behind a dialog or sheet: it fades in and out with the overlay. */
export const scrimClassName = [
  // The spacing scale has no 0 step, so `inset-0` emits nothing and the overlay collapsed
  // to 0×0; the explicit offsets give it the viewport.
  "fixed top-[0px] right-[0px] bottom-[0px] left-[0px] z-overlay bg-scrim",
  "data-[state=open]:animate-scrim-in data-[state=closed]:animate-scrim-out motion-reduce:animate-none",
].join(" ");

/**
 * The centred dialog card, shared with ConfirmDialog so the two match. It rises into
 * place and sinks away on close. The card is centred with the translate property and
 * the keyframes animate transform, so the motion never moves it off centre.
 */
export const dialogContentClassName = [
  "fixed top-1/2 left-1/2 z-modal w-[calc(100%-2*var(--gutter-screen))] max-w-narrow",
  // The card is the scroller, never a region inside it (design guide: a modal scrolls whole).
  "max-h-[calc(100dvh-2*var(--gutter-screen))] overflow-y-auto overscroll-contain",
  "-translate-x-1/2 -translate-y-1/2 rounded-3 border border-border bg-card",
  "p-(--box-padding-lg) shadow-3",
  "data-[state=open]:animate-dialog-in data-[state=closed]:animate-dialog-out motion-reduce:animate-none",
].join(" ");

/**
 * One layer of the dialog's content (title, description, field, actions). On open the
 * layers arrive in turn, one stagger step apart, so the dialog builds up as a stack.
 * They do not move on close: the card's exit carries them.
 */
export const dialogLayerClassName =
  "animate-layer-in [animation-delay:calc(var(--layer-index,0)*var(--stagger-step))] motion-reduce:animate-none";

export function dialogLayerStyle(index: number): CSSProperties {
  return { "--layer-index": index } as CSSProperties;
}

export function Dialog({
  open,
  onClose,
  onSubmit,
  title,
  description,
  children,
  actions,
  returnFocusTo,
  dirty = false,
  discardTitle,
}: DialogProps) {
  const submitted = useRef(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const { confirm } = useConfirm();

  async function requestClose() {
    if (
      dirty &&
      !(await confirm({
        title: discardTitle ?? t("dialog.discard_title"),
        body: t("dialog.discard_body"),
        confirmLabel: t("dialog.discard_confirm"),
        cancelLabel: t("dialog.keep_editing"),
      }))
    ) {
      return;
    }
    onClose();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // A form that refuses what was typed returns false and stays open, unsent.
    submitted.current = onSubmit() !== false;
  }

  return (
    <RadixDialog.Root
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) void requestClose();
      }}
    >
      <RadixDialog.Portal>
        <RadixDialog.Overlay className={scrimClassName} />
        <RadixDialog.Content
          // Radix warns about a dialog with no description unless told there is none.
          {...(description ? {} : { "aria-describedby": undefined })}
          ref={contentRef}
          onOpenAutoFocus={(event) => {
            submitted.current = false;
            const field = contentRef.current?.querySelector<HTMLElement>(FIRST_FIELD_SELECTOR);
            if (!field) return;
            event.preventDefault();
            field.focus();
          }}
          onCloseAutoFocus={(event) => {
            const target = returnFocusTo?.(submitted.current);
            if (!target) return;
            event.preventDefault();
            target.focus();
          }}
          className={dialogContentClassName}
        >
          <form onSubmit={submit}>
            <RadixDialog.Title
              className={cn("m-0 font-display text-300 leading-tight font-bold tracking-tight", dialogLayerClassName)}
              style={dialogLayerStyle(0)}
            >
              {title}
            </RadixDialog.Title>
            {description ? (
              <RadixDialog.Description
                className={cn("mt-2 mb-0 text-200 text-muted-foreground", dialogLayerClassName)}
                style={dialogLayerStyle(1)}
              >
                {description}
              </RadixDialog.Description>
            ) : null}
            <div className={cn("mt-4", dialogLayerClassName)} style={dialogLayerStyle(2)}>
              {children}
            </div>
            <div
              className={cn(
                "mt-4 flex flex-wrap justify-end gap-2",
                // Pinned to the card's foot on a phone, across the card's padding, so the
                // fields scroll under it. bottom-0 emits nothing on this spacing scale.
                "max-sm:sticky max-sm:bottom-[0px] max-sm:-mx-(--box-padding-lg) max-sm:-mb-(--box-padding-lg)",
                "max-sm:border-t max-sm:border-border max-sm:bg-card max-sm:px-(--box-padding-lg) max-sm:py-3",
                dialogLayerClassName,
              )}
              style={dialogLayerStyle(3)}
            >
              {actions}
            </div>
          </form>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

/** Wraps a Cancel button so it closes the dialog through `onClose`. */
export const DialogClose = RadixDialog.Close;
