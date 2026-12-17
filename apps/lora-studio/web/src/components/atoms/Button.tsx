import { Slot } from "@radix-ui/react-slot";
import { type VariantProps, cva } from "class-variance-authority";
import { LoaderCircle } from "lucide-react";
import { isValidElement, useState } from "react";
import type { ButtonHTMLAttributes, Ref } from "react";

import { cn } from "@/lib/cn";

/**
 * The one button in the app (apps/lora-studio/web/CLAUDE.md "The DRY gate"). Shapes match
 * design/app.css `.btn`; `asChild` renders a `<Link>` while keeping the styling, so
 * a navigational action is never a hand-styled anchor.
 *
 * Disabled fills a box only where the button already has one (primary, secondary,
 * destructive). A boxless button stays boxless with faded text, so an unavailable
 * action never draws more weight than the working ones beside it.
 */
const boxedDisabled = [
  "disabled:border-border disabled:bg-muted disabled:text-foreground-disabled",
  "aria-disabled:border-border aria-disabled:bg-muted aria-disabled:text-foreground-disabled",
];
const boxlessDisabled = [
  "disabled:bg-transparent disabled:text-foreground-disabled",
  "aria-disabled:bg-transparent aria-disabled:text-foreground-disabled",
];

const button = cva(
  [
    "inline-flex items-center justify-center gap-2 whitespace-nowrap no-underline",
    "rounded-control border font-medium leading-tight",
    "cursor-pointer transition-colors duration-fast ease-standard",
    "disabled:cursor-not-allowed aria-disabled:cursor-not-allowed aria-busy:cursor-progress",
  ],
  {
    variants: {
      variant: {
        primary: [
          "border-primary bg-primary text-primary-foreground hover:border-primary-hover hover:bg-primary-hover hover:text-primary-foreground active:border-primary-active active:bg-primary-active",
          boxedDisabled,
        ],
        secondary: [
          "border-border-strong bg-card text-foreground hover:bg-muted hover:text-foreground active:border-primary active:bg-muted",
          boxedDisabled,
        ],
        ghost: [
          "border-transparent bg-transparent text-muted-foreground hover:bg-muted hover:text-foreground active:bg-muted",
          boxlessDisabled,
        ],
        /** A destructive action that is not the point of the view. It reads neutral until
            hovered or focused and only then turns red, so a row of them does not repeat
            the brand red that marks the view's one primary action. */
        danger: [
          "border-transparent bg-transparent text-muted-foreground hover:bg-destructive-subtle hover:text-destructive focus-visible:text-destructive active:bg-destructive-subtle",
          boxlessDisabled,
        ],
        /** Filled red: the action that confirms a destructive step, as in ConfirmDialog.
            It fills with the primary red, which carries a white label in both themes;
            --destructive is the red for text, brighter in the dark theme. */
        destructive: [
          "border-primary bg-primary text-destructive-foreground hover:border-primary-hover hover:bg-primary-hover active:border-primary-active active:bg-primary-active",
          boxedDisabled,
        ],
        /** An action that reads as a link — the topbar's Sign out. */
        link: [
          "border-transparent bg-transparent text-link underline-offset-2 hover:text-link-hover hover:underline",
          boxlessDisabled,
        ],
      },
      size: {
        // A fingertip needs about 44 px; a mouse does not, so desktop keeps 36/32.
        md: "h-(--control-height) px-(--control-padding-x) text-200 pointer-coarse:min-h-(--touch-target-min) pointer-coarse:min-w-(--touch-target-min)",
        sm: "h-(--control-height-sm) px-2 text-caption pointer-coarse:min-h-(--touch-target-min) pointer-coarse:min-w-(--touch-target-min)",
        /** Sits inline in a sentence or a chrome row — no control box at all. */
        inline: "h-auto px-0 text-caption",
      },
      block: { true: "w-full", false: "" },
    },
    defaultVariants: { variant: "secondary", size: "md", block: false },
  },
);

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> &
  VariantProps<typeof button> & {
    ref?: Ref<HTMLButtonElement>;
    asChild?: boolean;
    /**
     * The action this button started is in flight. The button keeps its colours
     * and label (pass a busy label such as "Drafting…" if the wording should
     * change), shows a spinner, sets `aria-busy`, and ignores further presses, so
     * a second click cannot send the request twice. Use `disabled` only for an
     * action that is unavailable, never for one that is running.
     *
     * The button never gets narrower while busy: it keeps room for its idle label, so
     * a shorter busy label does not pull the controls beside it sideways. An icon-only
     * button (an `aria-label` and a single icon child) shows the spinner in place of
     * its icon, so its size does not change at all.
     */
    busy?: boolean;
    /**
     * Keeps room for the busy spinner while idle, so a button that keeps its label while
     * busy does not grow when pressed and push the buttons beside it (a Cancel to its
     * left in a right-aligned row). A full-width button has no neighbours to push and
     * does not need it.
     */
    reserveSpinner?: boolean;
  };

export function Button({
  className,
  variant,
  size,
  block,
  asChild = false,
  busy = false,
  reserveSpinner = false,
  type = "button",
  onClick,
  children,
  ...props
}: ButtonProps) {
  const Component = asChild ? Slot : "button";
  const iconOnly = isValidElement(children) && Boolean(props["aria-label"]);

  // The idle content is kept so the busy state can reserve its width. It is updated
  // during render (React's "storing information from previous renders" pattern), so
  // the first busy frame already has it.
  const [idleChildren, setIdleChildren] = useState(children);
  if (!busy && children !== idleChildren) setIdleChildren(children);

  return (
    <Component
      // Slot forwards to whatever child is passed (a Link), which has no `type`.
      {...(asChild ? {} : { type })}
      className={cn(button({ variant, size, block }), className)}
      aria-busy={busy || undefined}
      // preventDefault also stops a submit button from submitting its form again.
      onClick={busy ? (event) => event.preventDefault() : onClick}
      {...props}
    >
      {busy && !asChild ? (
        // One grid cell holds an invisible copy of the idle content with the busy content
        // on top, so the button is as wide as the wider of the two.
        <span className="grid place-items-center">
          <span aria-hidden className="invisible col-start-1 row-start-1 inline-flex items-center gap-2">
            {idleChildren}
          </span>
          <span className="col-start-1 row-start-1 inline-flex items-center gap-2">
            <LoaderCircle aria-hidden className="size-(--icon-size-sm) flex-none animate-spin" />
            {iconOnly ? null : children}
          </span>
        </span>
      ) : reserveSpinner && !asChild ? (
        // The same stack as the busy state, with an empty box where the spinner goes.
        <span className="grid place-items-center">
          <span aria-hidden className="invisible col-start-1 row-start-1 inline-flex items-center gap-2">
            <span className="size-(--icon-size-sm) flex-none" />
            {children}
          </span>
          <span className="col-start-1 row-start-1 inline-flex items-center gap-2">{children}</span>
        </span>
      ) : (
        children
      )}
    </Component>
  );
}
