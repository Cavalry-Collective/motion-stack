import { cloneElement, useId, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import { ErrorText } from "@/components/atoms/ErrorText";
import { HelpText } from "@/components/atoms/HelpText";
import { Label } from "@/components/atoms/Label";
import { Tooltip } from "@/components/atoms/Tooltip";
import { t } from "@/i18n";
import { cn } from "@/lib/cn";

/**
 * Label + control + help + error, wired together (apps/lora-studio/web/CLAUDE.md "Forms"):
 * the error sits inline next to its control, is associated through
 * `aria-describedby`, and marks the control invalid — so no screen has to remember
 * to do it. Usually the control is passed as an element and cloned with those props.
 *
 * When the control sits in a row with other controls (a key box with its Edit and Test
 * buttons), pass `children` as a function: it receives the id and descriptions to put
 * on the control itself, so the label still names the input rather than its row.
 *
 * `help` is a tooltip beside the label, not a line under the control (review round 8).
 * The words still reach the accessibility tree unconditionally, through a
 * visually-hidden description the control points at — a tooltip only exists while it is
 * hovered or focused, so it can never be the only copy of something worth reading.
 */
type ControlProps = {
  id?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
};

export type FieldProps = {
  label: ReactNode;
  children: ReactElement<ControlProps> | ((control: ControlProps) => ReactNode);
  help?: ReactNode;
  /**
   * A line under the control that is always on screen, for words the user must see
   * without asking ("Lost your phone? Enter one of your recovery codes instead.").
   */
  hint?: ReactNode;
  error?: ReactNode;
  /**
   * Characters used and allowed, for a control that caps its input. Both are needed —
   * a count with no ceiling tells the user nothing about when they will run out. The
   * control still carries its own `maxLength`; this only makes the limit visible before
   * typing stops working.
   */
  count?: number;
  max?: number;
  /**
   * Marks the field "(optional)" beside its label. Fields are required unless marked
   * otherwise and nothing is ever asterisked, so this is the only marker a form has
   * (design-guide.html → Forms → Required and optional fields).
   */
  optional?: boolean;
  /** A quiet note after the label, styled like the "(optional)" marker ("· from environment"). */
  labelNote?: ReactNode;
  /** A small action at the end of the label row, such as "Reset to recommended". */
  labelAction?: ReactNode;
  /**
   * Keeps the label for assistive technology only, for a control whose purpose the
   * surrounding group already shows on screen.
   */
  labelHidden?: boolean;
  className?: string;
};

export function Field({
  label,
  children,
  help,
  hint,
  error,
  count,
  max,
  optional = false,
  labelNote,
  labelAction,
  labelHidden = false,
  className,
}: FieldProps) {
  const id = useId();
  const helpId = `${id}-help`;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const countId = `${id}-count`;
  const [helpOpen, setHelpOpen] = useState(false);
  const helpOpenAtPress = useRef<boolean | null>(null);

  const counter =
    typeof count === "number" && typeof max === "number" ? (
      <span
        id={countId}
        className={cn(
          "justify-self-end text-caption tabular-nums",
          count >= max ? "text-destructive" : "text-muted-foreground",
        )}
      >
        {t("field.character_count", { count, max })}
      </span>
    ) : null;

  const describedBy = [help ? helpId : null, hint ? hintId : null, counter ? countId : null, error ? errorId : null]
    .filter(Boolean)
    .join(" ");

  return (
    // content-start: beside a taller field (one showing an error) in a grid row, the
    // rows would otherwise spread out and push this label and control down.
    <div className={cn("grid min-w-0 content-start gap-1 [&>*]:min-w-0", className)}>
      <div className={labelHidden ? "sr-only" : "flex items-center gap-1"}>
        <Label htmlFor={id}>
          {label}
          {optional ? (
            <span className="ml-1 font-normal text-muted-foreground">{t("field.optional")}</span>
          ) : null}
          {labelNote ? <span className="ml-1 font-normal text-muted-foreground">{labelNote}</span> : null}
        </Label>
        {help ? (
          <>
            {/* Beside the mark, top-aligned with it: above, the tip would cover the field
                before this one, and to the left it could cross into a side rail. */}
            <Tooltip content={help} side="right" align="start" open={helpOpen} onOpenChange={setHelpOpen}>
              <button
                type="button"
                aria-label={t("field.help_aria")}
                // Radix opens a tooltip on hover and focus only, never on a tap, so a phone
                // could not read the help. A press toggles it. Radix closes the tip on
                // pointer down, before the click, so the toggle reads the state from then.
                onPointerDown={() => {
                  helpOpenAtPress.current = helpOpen;
                }}
                onClick={(event) => {
                  // Stops Radix's own close-on-click, which would undo the toggle.
                  event.preventDefault();
                  const wasOpen = helpOpenAtPress.current ?? helpOpen;
                  helpOpenAtPress.current = null;
                  setHelpOpen(!wasOpen);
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
              {help}
            </span>
          </>
        ) : null}
        {labelAction ? <div className="ml-auto flex-none">{labelAction}</div> : null}
      </div>
      {typeof children === "function"
        ? children({ id, "aria-describedby": describedBy || undefined, "aria-invalid": error ? true : undefined })
        : cloneElement(children, {
            id,
            "aria-describedby": describedBy || undefined,
            "aria-invalid": error ? true : children.props["aria-invalid"],
          })}
      {hint ? <HelpText id={hintId}>{hint}</HelpText> : null}
      {counter}
      {error ? <ErrorText id={errorId}>{error}</ErrorText> : null}
    </div>
  );
}
