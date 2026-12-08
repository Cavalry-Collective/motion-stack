import { useState } from "react";

import { Button } from "@/components/atoms/Button";
import { Textarea } from "@/components/atoms/Textarea";
import { Thumb } from "@/components/atoms/Thumb";
import { useConfirm } from "@/components/molecules/ConfirmDialog";
import { ErrorState } from "@/components/molecules/ErrorState";
import { Field } from "@/components/molecules/Field";
import { Panel } from "@/components/molecules/Panel";
import { t } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { errorCorrelationId, errorMessage } from "@/lib/error-message";
import { deleteItem, updateItem } from "@/services/dataset";
import type { DatasetItem } from "@/services/dataset";

/**
 * design/wizard-captions.html's per-image drawer: the caption, written straight to
 * PATCH /items/:id — which is what marks the item hand-edited, so the next caption job
 * leaves it alone unless overwrite is on (update-item.js).
 *
 * There is no tags editor. The caption is the whole contract with the trainer:
 * build-dataset-zip.js writes one `images/NNN.txt` per image holding the caption alone,
 * and nothing in the training path ever read `item.tags` — so the field was a control
 * that looked like it shaped training and did not (review round 10). The column and the
 * caption job still populate it; only the misleading editor is gone.
 */
export function CaptionItemDrawer({
  item,
  position,
  onClose,
  onChanged,
  onRegenerate,
}: {
  item: DatasetItem;
  /** 1-based place in the grid — the mockup titles a plain upload "Image 01". */
  position: number;
  onClose: () => void;
  onChanged: () => void;
  /** Clears this caption and re-runs Gemini over the images that have none. */
  onRegenerate: (item: DatasetItem) => Promise<void>;
}) {
  const { confirm } = useConfirm();
  const [caption, setCaption] = useState(item.caption ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [errorFallbackKey, setErrorFallbackKey] = useState<MessageKey>("captions.action_error");

  const title = item.label ?? item.slotId ?? t("captions.image_position", { position });

  async function run(fallbackKey: MessageKey, action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    setErrorFallbackKey(fallbackKey);
    try {
      await action();
      return true;
    } catch (cause) {
      setError(cause);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function commitCaption(next: string) {
    if (next === (item.caption ?? "")) return;
    setCaption(next);
    if (await run("captions.save_error", () => updateItem(item.id, { caption: next }))) onChanged();
  }

  async function handleRemove() {
    if (!(await confirm({ title: t("captions.remove_confirm") }))) return;
    if (await run("captions.remove_error", () => deleteItem(item.id))) {
      onChanged();
      onClose();
    }
  }

  return (
    <Panel
      title={title}
      titleId="captions-drawer-title"
      actions={
        <Button variant="ghost" size="sm" aria-label={t("captions.close_drawer")} onClick={onClose}>
          ✕
        </Button>
      }
    >
      <Thumb ratio="square" className="h-[calc(var(--spacing-6)*3.75)]">
        {item.url ? (
          <img src={item.url} alt={title} className="absolute inset-0 h-full w-full object-cover" />
        ) : null}
      </Thumb>
      <p className="m-0 font-mono text-caption break-all text-muted-foreground">{item.label}</p>

      <Field label={t("captions.caption_label")}>
        <Textarea
          rows={4}
          value={caption}
          disabled={busy}
          onChange={(event) => setCaption(event.target.value)}
          onBlur={(event) => void commitCaption(event.target.value)}
        />
      </Field>

      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={busy}
          onClick={() => void run("captions.regenerate_error", () => onRegenerate(item))}
        >
          {t("captions.regenerate")}
        </Button>
        <Button size="sm" disabled={busy} onClick={() => void commitCaption("")}>
          {t("captions.clear")}
        </Button>
        <Button size="sm" variant="danger" disabled={busy} onClick={handleRemove}>
          {t("captions.remove")}
        </Button>
      </div>

      {error ? (
        <ErrorState
          title={errorMessage(error, errorFallbackKey)}
          correlationId={errorCorrelationId(error)}
        />
      ) : null}
    </Panel>
  );
}
