import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { createContext, useContext, useEffect, useId, useRef, useState } from "react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";

import { Button } from "@/components/atoms/Button";
import { cn } from "@/lib/cn";

/**
 * The row/section overflow menu (design/app.css `.menu-pop`). Radix owns focus
 * trapping, typeahead and Esc; the content renders in a portal so no ancestor's
 * transform or overflow can bury it (apps/lora-studio/web/CLAUDE.md "Navigation chrome,
 * overlays & scroll").
 *
 * A `MenuConfirm` item does not act when chosen: it swaps the menu's body for an
 * inline confirmation (design/studio-redesign.html `.menu__confirm`). Keep returns to
 * the items; Confirm runs the action and closes. Closing the menu any other way
 * discards the pending confirmation, so the next open starts from the items.
 */
export type MenuPopProps = {
  /** Any control — passed through `asChild`, so it keeps its own styling. */
  trigger: ReactNode;
  children: ReactNode;
  align?: "start" | "end";
  className?: string;
  /** Radix returns focus to the trigger on close; an item that moves focus elsewhere prevents it here. */
  onCloseAutoFocus?: (event: Event) => void;
};

type ConfirmRequest = {
  title: ReactNode;
  confirmLabel: string;
  keepLabel: string;
  onConfirm: () => void;
};

/**
 * Position of the asking item among the menu's items, so Keep can focus it again, and
 * the side the menu opened on, so the shorter confirmation stays there.
 */
type PendingConfirm = ConfirmRequest & { originIndex: number; side: "top" | "bottom" };

/**
 * The keyboard highlight: the app's focus outline, inset. Radix also highlights an item
 * under the mouse, so it applies only while the content carries `data-keyboard`; a hover
 * keeps the grey fill alone.
 */
const keyboardHighlightClassName =
  "in-data-keyboard:data-highlighted:outline-solid in-data-keyboard:data-highlighted:outline-(length:--focus-ring-width) in-data-keyboard:data-highlighted:outline-ring in-data-keyboard:data-highlighted:outline-offset-[calc(-1*var(--focus-ring-width))]";

/**
 * The menu grows out of the control that opened it and fades on close. Radix sets the
 * transform origin to the trigger's side and keeps the content mounted until the close
 * animation ends. A menu that flipped above its trigger rises instead of dropping.
 */
const menuMotionClassName = [
  "origin-(--radix-dropdown-menu-content-transform-origin)",
  "data-[state=open]:animate-menu-in data-[side=top]:data-[state=open]:animate-menu-in-above",
  "data-[state=closed]:animate-menu-out motion-reduce:animate-none",
].join(" ");

const MenuConfirmContext = createContext<((request: ConfirmRequest, origin: HTMLElement) => void) | null>(null);

const menuItemsIn = (content: HTMLElement | null) =>
  Array.from(content?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);

export function MenuPop({ trigger, children, align = "end", className, onCloseAutoFocus }: MenuPopProps) {
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const returnFocusIndex = useRef<number | null>(null);

  // The item that opened the confirmation unmounted with the rest of the list (and
  // remounts as a new element), so focus returns to it by position once the list is
  // back, rather than falling to the first item.
  useEffect(() => {
    if (pending || returnFocusIndex.current === null) return;
    menuItemsIn(contentRef.current)[returnFocusIndex.current]?.focus();
    returnFocusIndex.current = null;
  }, [pending]);

  function askToConfirm(request: ConfirmRequest, origin: HTMLElement) {
    setPending({
      ...request,
      originIndex: menuItemsIn(contentRef.current).indexOf(origin),
      // Radix places the content again when it shrinks to the confirmation, and could
      // flip it to the other side of the trigger. Pinning the side keeps the question
      // where the menu was.
      side: contentRef.current?.dataset.side === "top" ? "top" : "bottom",
    });
  }

  return (
    <DropdownMenu.Root
      onOpenChange={(open) => {
        if (!open) setPending(null);
      }}
    >
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          ref={contentRef}
          onCloseAutoFocus={onCloseAutoFocus}
          side={pending?.side ?? "bottom"}
          align={align}
          sideOffset={4}
          onKeyDown={(event) => {
            event.currentTarget.dataset.keyboard = "";
          }}
          onPointerMove={(event) => {
            delete event.currentTarget.dataset.keyboard;
          }}
          // Keeps the menu a gutter (16 px) away from the screen edge, and the max
          // width below wraps long names instead of running off a phone.
          collisionPadding={16}
          className={cn(
            "z-popover grid min-w-[min(var(--menu-pop-min-width),calc(100vw-2*var(--gutter-screen)))] max-w-[calc(100vw-2*var(--gutter-screen))] gap-1 rounded-3 border border-border bg-card p-2 shadow-2",
            menuMotionClassName,
            className,
          )}
        >
          {pending ? (
            <MenuConfirmStep
              pending={pending}
              onKeep={() => {
                returnFocusIndex.current = pending.originIndex;
                setPending(null);
              }}
            />
          ) : (
            <MenuConfirmContext.Provider value={askToConfirm}>{children}</MenuConfirmContext.Provider>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function MenuConfirmStep({ pending, onKeep }: { pending: PendingConfirm; onKeep: () => void }) {
  const titleId = useId();
  const keepId = useId();

  // Keep takes focus, as the confirm dialog's Cancel does: the Enter that chose the
  // destructive item must not also confirm it.
  useEffect(() => {
    document.getElementById(keepId)?.focus();
  }, [keepId]);

  return (
    // The panel width caps a long name, which wraps instead of stretching across the table.
    <div role="group" aria-labelledby={titleId} className="grid max-w-(--panel-width) gap-2 p-2">
      <p id={titleId} className="m-0 text-200 leading-tight text-foreground [overflow-wrap:anywhere]">
        {pending.title}
      </p>
      {/* Keep first and a filled confirm last, in the order ConfirmDialog uses. */}
      <div className="flex flex-wrap justify-end gap-2">
        <MenuControl
          onSelect={(event) => {
            // Stay open: Keep goes back to the items, it does not dismiss the menu.
            event.preventDefault();
            onKeep();
          }}
        >
          <Button id={keepId} size="sm">
            {pending.keepLabel}
          </Button>
        </MenuControl>
        <MenuControl onSelect={() => pending.onConfirm()}>
          <Button variant="destructive" size="sm">
            {pending.confirmLabel}
          </Button>
        </MenuControl>
      </div>
    </div>
  );
}

export type MenuConfirmProps = Omit<ComponentPropsWithoutRef<typeof DropdownMenu.Item>, "onSelect" | "title"> & {
  /** Names the target and the consequence: "Delete Mira and its dataset?" */
  title: ReactNode;
  confirmLabel: string;
  keepLabel: string;
  onConfirm: () => void;
};

/** A destructive menu item that asks before it acts. Must sit inside a `MenuPop`. */
export function MenuConfirm({
  title,
  confirmLabel,
  keepLabel,
  onConfirm,
  className,
  ...props
}: MenuConfirmProps) {
  const askToConfirm = useContext(MenuConfirmContext);
  if (!askToConfirm) throw new Error("MenuConfirm must be rendered inside <MenuPop>.");

  return (
    <MenuItem
      destructive
      className={className}
      onSelect={(event) => {
        // Stay open: choosing the item only asks; the confirmation step acts.
        event.preventDefault();
        askToConfirm({ title, confirmLabel, keepLabel, onConfirm }, event.currentTarget as HTMLElement);
      }}
      {...props}
    />
  );
}

export type MenuItemProps = ComponentPropsWithoutRef<typeof DropdownMenu.Item> & {
  destructive?: boolean;
};

export function MenuItem({ className, destructive = false, ...props }: MenuItemProps) {
  return (
    <DropdownMenu.Item
      className={cn(
        "grid cursor-pointer content-center gap-1 rounded-1 p-2 text-200 leading-tight outline-none",
        "pointer-coarse:min-h-(--touch-target-min)",
        "data-highlighted:bg-muted",
        keyboardHighlightClassName,
        destructive ? "text-destructive" : "text-foreground",
        className,
      )}
      {...props}
    />
  );
}

/**
 * A control of its own styling (a `Button`) that takes part in the menu's arrow-key
 * focus. A plain button inside the menu is skipped by the arrows, and Tab is kept by the
 * menu, so it could not be reached from the keyboard at all. Choosing it closes the menu
 * unless `onSelect` calls `event.preventDefault()`.
 */
export function MenuControl({
  className,
  ...props
}: Omit<ComponentPropsWithoutRef<typeof DropdownMenu.Item>, "asChild">) {
  return <DropdownMenu.Item asChild className={cn(keyboardHighlightClassName, className)} {...props} />;
}

/** A non-interactive group heading inside the menu. */
export function MenuLabel({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof DropdownMenu.Label>) {
  return (
    <DropdownMenu.Label
      className={cn("px-2 pt-2 pb-1 text-caption text-muted-foreground", className)}
      {...props}
    />
  );
}

export function MenuSeparator({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof DropdownMenu.Separator>) {
  return <DropdownMenu.Separator className={cn("my-1 h-px bg-border", className)} {...props} />;
}

export const MenuRadioGroup = DropdownMenu.RadioGroup;

/**
 * An exclusive-choice row. Radix carries the checked state (`value` on the group);
 * the dot renders through ItemIndicator so only the active row shows it.
 */
export function MenuRadioItem({
  className,
  children,
  ...props
}: ComponentPropsWithoutRef<typeof DropdownMenu.RadioItem>) {
  return (
    <DropdownMenu.RadioItem
      className={cn(
        "flex cursor-pointer items-center gap-2 rounded-1 p-2 text-200 leading-tight outline-none",
        "pointer-coarse:min-h-(--touch-target-min)",
        "text-foreground data-highlighted:bg-muted",
        keyboardHighlightClassName,
        className,
      )}
      {...props}
    >
      <span aria-hidden className="grid size-3 place-items-center">
        <DropdownMenu.ItemIndicator className="size-2 rounded-round bg-primary" />
      </span>
      {children}
    </DropdownMenu.RadioItem>
  );
}
