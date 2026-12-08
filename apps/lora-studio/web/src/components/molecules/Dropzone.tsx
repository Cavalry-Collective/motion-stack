import { LoaderCircle } from "lucide-react";
import { useState } from "react";
import type { ChangeEvent, DragEvent, ReactNode } from "react";

import { Button } from "@/components/atoms/Button";
import { cn } from "@/lib/cn";

/**
 * The drag-or-browse file target (design/wizard-upload.html): a dashed drop area
 * that lights up while a drag hovers it, with a browse button whose hidden input
 * covers it. One molecule so Upload and References can't drift — the drop, the
 * drag styling and the input-overlay quirk live here once.
 */
export function Dropzone({
  title,
  hint,
  browseLabel,
  inputLabel,
  accept,
  multiple = false,
  disabled = false,
  busy = false,
  onFiles,
  children,
  size = "area",
  className,
}: {
  title: ReactNode;
  hint?: ReactNode;
  /** The visible button copy — the parent swaps it while an upload is in flight. */
  browseLabel: ReactNode;
  /** Accessible name for the file input itself. */
  inputLabel: string;
  accept: string;
  multiple?: boolean;
  disabled?: boolean;
  /** An upload from this drop area is in flight: the button keeps its look, shows a
   * spinner and takes no new files until it lands (Button `busy`). */
  busy?: boolean;
  onFiles: (files: FileList) => void;
  /** Extra content under the button — a batch progress bar, a hint line. */
  children?: ReactNode;
  /** `area` is the large upload target; `row` is one compact line for an optional input. */
  size?: "area" | "row";
  className?: string;
}) {
  const [dragging, setDragging] = useState(false);
  const refusing = disabled || busy;

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    if (!refusing && event.dataTransfer.files.length > 0) onFiles(event.dataTransfer.files);
  }

  function handleInputChange(event: ChangeEvent<HTMLInputElement>) {
    if (event.target.files && event.target.files.length > 0) onFiles(event.target.files);
    // Reset so picking the same file again still fires a change event.
    event.target.value = "";
  }

  return (
    <div
      onDragOver={(event) => {
        event.preventDefault();
        if (!refusing) setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={handleDrop}
      className={cn(
        "rounded-2 border-dashed border-border-strong bg-muted",
        size === "area"
          ? "grid justify-items-center gap-2 border-2 p-5 text-center"
          : "flex flex-wrap items-center gap-x-3 gap-y-1 border px-3 py-2 text-left",
        dragging && "border-foreground bg-accent",
        className,
      )}
    >
      {size === "area" ? (
        <strong>{title}</strong>
      ) : (
        <span className="text-200 font-medium">{title}</span>
      )}
      {hint ? (
        <span className={cn("text-caption text-muted-foreground", size === "row" && "grow basis-(--table-col-lg)")}>{hint}</span>
      ) : null}
      {/* inline-flex, not the default inline: an inline box gives the absolutely
          positioned input a zero-height containing block, and it spills sideways. */}
      {/* Secondary: the screen's one primary action is its Continue (FR-030). */}
      <label className={cn("relative inline-flex", size === "row" && "ml-auto")}>
        <Button asChild variant="secondary" busy={busy} aria-disabled={disabled || undefined}>
          {/* Button draws its spinner only for a real <button>, so the span carries it. */}
          <span>
            {busy ? <LoaderCircle aria-hidden className="size-(--icon-size-sm) flex-none animate-spin" /> : null}
            {browseLabel}
          </span>
        </Button>
        <input
          type="file"
          accept={accept}
          multiple={multiple}
          disabled={refusing}
          aria-label={inputLabel}
          className={cn(
            "absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed",
            busy && "disabled:cursor-progress",
          )}
          onChange={handleInputChange}
        />
      </label>
      {children}
    </div>
  );
}
