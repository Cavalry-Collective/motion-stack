import { useId, useRef, useState } from "react";
import type { ReactNode, Ref } from "react";

import { Upload } from "lucide-react";

import { Button } from "@/components/atoms/Button";
import { Label } from "@/components/atoms/Label";
import { Textarea } from "@/components/atoms/Textarea";
import { ActionError } from "@/components/molecules/ActionError";
import { t } from "@/i18n";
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
 * prompt and Train's post-training test. "Create prompt from image" turns a picture into
 * words for the box and then lets the picture go, since the render works from words
 * alone.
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
  const fileInput = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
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

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <Label htmlFor={id} className="text-300 font-semibold">
          {label}
        </Label>
        {headerAction}
      </div>
      {description}
      <Textarea
        id={id}
        ref={textareaRef}
        rows={rows}
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        className="text-300"
        onChange={(event) => {
          setAdded(false);
          onChange(event.target.value);
        }}
        onKeyDown={(event) => {
          if (!onSubmit || event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
          event.preventDefault();
          onSubmit();
        }}
      />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button
          size="sm"
          busy={reading}
          disabled={disabled || reading}
          onClick={() => fileInput.current?.click()}
        >
          <Upload aria-hidden className="size-(--icon-size-sm)" />
          {t("prompt_box.from_image")}
        </Button>
        <input
          ref={fileInput}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          aria-label={t("prompt_box.from_image")}
          className="sr-only"
          tabIndex={-1}
          onChange={(event) => {
            const file = event.target.files?.[0];
            // Cleared so picking the same file again still fires.
            event.target.value = "";
            if (file) void fromImage(file);
          }}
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
