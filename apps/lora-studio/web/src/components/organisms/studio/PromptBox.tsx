import { useId, useState } from "react";
import type { ClipboardEvent, DragEvent, ReactNode, Ref } from "react";

import { Label } from "@/components/atoms/Label";
import { Textarea } from "@/components/atoms/Textarea";
import { ActionError } from "@/components/molecules/ActionError";
import { Dropzone, imageFileFromTransfer } from "@/components/molecules/Dropzone";
import { t } from "@/i18n";
import { cn } from "@/lib/cn";
import { suggestPrompt } from "@/services/preview";

import { readReferenceImage } from "./reference-image";

/**
 * The words an image was turned into, added after what the box already holds. The
 * writer leads every prompt with the trigger word, so that lead is dropped when the box
 * already has words: the trigger word, if the creator typed it, is already there.
 */
export function appendImageWords(current: string, imageWords: string, triggerWord: string | null): string {
  const typed = current.trim().replace(/,$/, "");
  if (!typed) return imageWords.trim();
  let words = imageWords.trim();
  if (triggerWord && words.toLowerCase().startsWith(triggerWord.toLowerCase())) {
    words = words.slice(triggerWord.length).replace(/^[\s,.]+/, "");
  }
  return words ? `${typed}, ${words}` : typed;
}

/**
 * The image prompt, the same box wherever a picture is made from words: Review's own
 * prompt and Train's post-training test. A picture dropped on the box, pasted into it,
 * or chosen with "Create prompt from image" turns into words for the box. The picture
 * then goes, since the render works from words alone.
 */
export function PromptBox({
  workflowId,
  triggerWord,
  label,
  value,
  onChange,
  placeholder,
  disabled = false,
  headerAction = null,
  description = null,
  onSubmit,
  textareaRef,
  rows = 3,
}: {
  workflowId: string;
  triggerWord: string | null;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  /** Drawn at the end of the label's line, such as Train's Reset. */
  headerAction?: ReactNode;
  description?: ReactNode;
  /** ⌘/Ctrl+Enter; a plain Enter stays a new line. */
  onSubmit?: () => void;
  textareaRef?: Ref<HTMLTextAreaElement>;
  /** Lines the box shows before it scrolls; a list of prompts uses fewer. */
  rows?: number;
}) {
  const id = useId();
  const [reading, setReading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [added, setAdded] = useState(false);
  const [error, setError] = useState<{ cause: unknown; retry: () => void } | null>(null);

  async function fromImage(file: File) {
    setReading(true);
    setError(null);
    setAdded(false);
    try {
      const image = await readReferenceImage(file);
      const words = await suggestPrompt(workflowId, {
        reference_image: { data: image.data, content_type: image.contentType },
      });
      onChange(appendImageWords(value, words, triggerWord));
      setAdded(true);
    } catch (cause) {
      setError({ cause, retry: () => void fromImage(file) });
    } finally {
      setReading(false);
    }
  }

  function takeImage(file: File | null) {
    if (!file || disabled || reading) return;
    void fromImage(file);
  }

  function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const file = imageFileFromTransfer(event.clipboardData);
    if (!file) return;
    event.preventDefault();
    takeImage(file);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    takeImage(imageFileFromTransfer(event.dataTransfer));
  }

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <Label htmlFor={id} className="text-300 font-semibold">
          {label}
        </Label>
        {headerAction}
      </div>
      {description}
      <div
        className="grid gap-2"
        onDragOver={(event) => {
          event.preventDefault();
          if (!disabled && !reading) setDragging(true);
        }}
        onDragLeave={(event) => {
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
          setDragging(false);
        }}
        onDrop={handleDrop}
      >
        <Textarea
          id={id}
          ref={textareaRef}
          rows={rows}
          value={value}
          placeholder={placeholder}
          disabled={disabled}
          className={cn("text-300", dragging && "border-foreground bg-accent")}
          onChange={(event) => {
            setAdded(false);
            onChange(event.target.value);
          }}
          onPaste={handlePaste}
          onKeyDown={(event) => {
            if (!onSubmit || event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
            event.preventDefault();
            onSubmit();
          }}
        />
        <Dropzone
          size="row"
          title={t("prompt_box.drop")}
          hint={t("prompt_box.drop_hint")}
          browseLabel={t("prompt_box.from_image")}
          inputLabel={t("prompt_box.from_image")}
          accept="image/jpeg,image/png,image/webp"
          disabled={disabled}
          busy={reading}
          onFiles={(files) => takeImage(Array.from(files).find((file) => file.type.startsWith("image/")) ?? null)}
        />
        {added ? (
          <span aria-live="polite" className="text-caption text-muted-foreground">
            {t("prompt_box.added")}
          </span>
        ) : null}
      </div>
      {error ? <ActionError error={error.cause} fallbackKey="prompt_box.error" onRetry={error.retry} /> : null}
    </div>
  );
}
