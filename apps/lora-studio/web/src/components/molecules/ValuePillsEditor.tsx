import { Check, X } from "lucide-react";
import { useState } from "react";

import { Badge } from "@/components/atoms/Badge";
import { Input } from "@/components/atoms/Input";
import { cn } from "@/lib/cn";

/**
 * Shared value editor — pills built on `Badge`, entry on `Input`. Enter (or leaving the
 * box) adds what was typed as one value: commas stay part of it, because values such as
 * "slim woman, East Asian" carry them.
 *
 * With `selected`, each pill's label is also a toggle (`aria-pressed`) choosing which
 * values are picked by default, as Settings → Coverage axes needs. A picked pill is
 * filled and ticked, an unpicked one is dashed, so the choice reads without colour.
 * Removing a value leaves `selected` to the caller, which owns both lists.
 */
export function ValuePillsEditor({
  values,
  disabled = false,
  onChange,
  selected,
  onSelectedChange,
  selectLabel,
  label,
  placeholder,
  removeLabel,
  className,
}: {
  values: string[];
  disabled?: boolean;
  onChange: (values: string[]) => void;
  selected?: string[];
  onSelectedChange?: (selected: string[]) => void;
  /** Accessible name for a pill's toggle, e.g. "Pick front by default". */
  selectLabel?: (value: string) => string;
  /** Accessible name for the entry input. */
  label: string;
  placeholder: string;
  removeLabel: (value: string) => string;
  className?: string;
}) {
  const [draft, setDraft] = useState("");

  function commitDraft() {
    const value = draft.trim();
    if (value === "") return;
    if (!values.includes(value)) onChange([...values, value]);
    setDraft("");
  }

  return (
    <div
      className={cn(
        "flex min-h-(--control-height-sm) flex-wrap items-center gap-1 rounded-1 border border-border bg-card p-1",
        // The entry box draws no ring of its own, so focus rings the whole rounded editor.
        "has-[input:focus-visible]:outline-(length:--focus-ring-width) has-[input:focus-visible]:outline-offset-(length:--focus-ring-offset)",
        "has-[input:focus-visible]:outline-ring has-[input:focus-visible]:outline-solid",
        disabled && "bg-muted",
        className,
      )}
    >
      {values
        .filter((value) => value.trim())
        .map((value) => {
          const selectable = selected !== undefined && onSelectedChange !== undefined;
          const picked = selectable && selected.includes(value);
          return (
            <Badge
              key={value}
              intent="neutral"
              className={cn(
                "font-normal text-foreground",
                // Picked is a selected state, so it takes neutral emphasis, never red (FR-030).
                selectable &&
                  (picked
                    ? "border-foreground bg-foreground text-foreground-inverse"
                    : "border-dashed border-border-strong bg-card text-muted-foreground"),
              )}
            >
              {selectable ? (
                <button
                  type="button"
                  disabled={disabled}
                  aria-pressed={picked}
                  aria-label={selectLabel?.(value)}
                  className="inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-inherit disabled:cursor-not-allowed"
                  onClick={() =>
                    onSelectedChange(picked ? selected.filter((entry) => entry !== value) : [...selected, value])
                  }
                >
                  {picked ? (
                    <Check aria-hidden className="size-(--icon-size-xs) flex-none animate-check-in motion-reduce:animate-none" />
                  ) : null}
                  {value}
                </button>
              ) : (
                value
              )}
              <button
                type="button"
                disabled={disabled}
                className={cn(
                  "relative grid cursor-pointer place-items-center border-0 bg-transparent p-0 disabled:cursor-not-allowed disabled:opacity-50",
                  // A 24 px hit area on touch, without changing how the 12 px mark looks.
                  "pointer-coarse:after:absolute pointer-coarse:after:inset-[calc((var(--icon-size-xs)-var(--icon-size-lg))/2)] pointer-coarse:after:content-['']",
                  selectable
                    ? "text-inherit"
                    : "text-muted-foreground transition-colors duration-fast ease-standard hover:text-foreground active:text-foreground",
                )}
                aria-label={removeLabel(value)}
                onClick={() => onChange(values.filter((entry) => entry !== value))}
              >
                <X aria-hidden className="size-(--icon-size-xs)" />
              </button>
            </Badge>
          );
        })}
      <Input
        className="h-auto min-w-(--value-input-min-width) w-auto flex-1 rounded-none border-0 bg-card px-1 text-caption focus-visible:outline-none disabled:bg-muted"
        value={draft}
        disabled={disabled}
        placeholder={placeholder}
        aria-label={label}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commitDraft();
          } else if (event.key === "Backspace" && draft === "" && values.length > 0) {
            onChange(values.slice(0, -1));
          }
        }}
        onBlur={() => {
          if (draft.trim()) commitDraft();
        }}
      />
    </div>
  );
}
