import { ChevronDown } from "lucide-react";
import { useImperativeHandle, useRef } from "react";
import type { KeyboardEvent, PointerEvent, ReactNode, Ref } from "react";

import { Button } from "@/components/atoms/Button";
import { MenuPop } from "@/components/molecules/MenuPop";
import { cn } from "@/lib/cn";

/**
 * A button joined to a chevron that opens a menu of other ways to do the same action.
 * The main part does the default; the menu holds the variants. While the action is busy
 * or unavailable the chevron is unavailable too, so a variant cannot start a second run.
 *
 * Busy keeps both halves the same size and colour: the main half keeps its label and
 * sets `aria-busy`, and the spinner takes the chevron's place. A spinner beside the label
 * would widen the control and push its neighbours sideways.
 *
 * Only primary and secondary are offered: the joined edge needs a visible box to divide.
 */
export type SplitButtonProps = {
  children: ReactNode;
  onClick: () => void;
  /** Names the chevron for assistive technology: "More ways to write instructions". */
  menuLabel: string;
  /** `MenuItem`s. */
  menu: ReactNode;
  variant?: "primary" | "secondary";
  size?: "md" | "sm";
  busy?: boolean;
  disabled?: boolean;
  /**
   * Lets a caller find either half to put focus back on it. A dialog opened from a menu
   * item needs it: the item is gone by the time the dialog closes.
   */
  ref?: Ref<SplitButtonHandle>;
};

export type SplitButtonHandle = {
  mainButton: () => HTMLButtonElement | null;
  menuButton: () => HTMLButtonElement | null;
};

// The halves share an edge, so each one's focus outline falls under its neighbour unless
// the focused half is painted on top.
const raiseFocused = "relative focus-visible:z-[1]";

export function SplitButton({
  children,
  onClick,
  menuLabel,
  menu,
  variant = "secondary",
  size = "md",
  busy = false,
  disabled = false,
  ref,
}: SplitButtonProps) {
  const mainRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLButtonElement>(null);
  useImperativeHandle(ref, () => ({
    mainButton: () => mainRef.current,
    menuButton: () => menuRef.current,
  }));

  // Radix opens the menu on pointer down and on Enter, Space or the arrow keys, not on
  // click, so a busy chevron stops those events before the trigger sees them.
  const holdWhileBusy = (event: PointerEvent | KeyboardEvent) => {
    if (busy && !(event.type === "keydown" && (event as KeyboardEvent).key === "Tab")) event.preventDefault();
  };

  return (
    <span className="inline-flex items-stretch">
      <Button
        ref={mainRef}
        variant={variant}
        size={size}
        disabled={disabled}
        aria-busy={busy || undefined}
        onClick={busy ? undefined : onClick}
        className={cn("rounded-r-none border-r-0", raiseFocused)}
      >
        {children}
      </Button>
      <MenuPop
        align="end"
        trigger={
          <Button
            ref={menuRef}
            variant={variant}
            size={size}
            busy={busy}
            disabled={!busy && disabled}
            aria-label={menuLabel}
            onPointerDown={holdWhileBusy}
            onKeyDown={holdWhileBusy}
            // The primary fill hides its own border, so the divide takes the hover shade.
            className={cn("rounded-l-none px-1", variant === "primary" && "border-l-primary-hover", raiseFocused)}
          >
            <ChevronDown className="size-(--icon-size-sm)" aria-hidden />
          </Button>
        }
      >
        {menu}
      </MenuPop>
    </span>
  );
}
