import { useState } from "react";

import { X } from "lucide-react";

import { Button } from "@/components/atoms/Button";
import { Textarea } from "@/components/atoms/Textarea";
import { Thumb } from "@/components/atoms/Thumb";
import { ErrorState } from "@/components/molecules/ErrorState";
import { Field } from "@/components/molecules/Field";
import { Panel } from "@/components/molecules/Panel";
import { useConfirm } from "@/components/molecules/ConfirmDialog";
import { t } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { errorCorrelationId, errorMessage } from "@/lib/error-message";
import { formatDateTime } from "@/lib/format-date";
import { deleteItem, regenerateItem } from "@/services/dataset";
import type { DatasetItem } from "@/services/dataset";
import type { Reference } from "@/services/workflows";

/**
 * Review item drawer: preview, refine from the current image, and discard.
 */
export function ReviewItemDrawer({
  item,
  coverageLabel,
  instruction,
  onInstructionChange,
  refinedFromVersionId,
  onRefineStarted,
  onClose,
  onChanged,
}: {
  item: DatasetItem;
  /** Axis name + value coverage line from the plan matrix (preferred title). */
  coverageLabel?: string | null;
  instruction?: string;
  onInstructionChange?: (value: string) => void;
  refinedFromVersionId?: string | null;
  onRefineStarted?: (versionId: string | null) => void;
  references?: Reference[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const { confirm } = useConfirm();
  const [localInstruction, setLocalInstruction] = useState("");
  const [localRefinedFromVersionId, setLocalRefinedFromVersionId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [errorFallbackKey, setErrorFallbackKey] = useState<MessageKey>("review.action_error");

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

  /**
   * The version the running refine was asked to improve on. A refine is not over when
   * the POST returns — it is over when the new render lands, which the grid's 3s poll
   * delivers, and in between the item still reads exactly as it did before. Holding the
   * version it started from is what covers that gap; a failed job ends the wait without
   * producing one.
   */
  const currentInstruction = instruction ?? localInstruction;
  const currentRefinedFromVersionId = refinedFromVersionId ?? localRefinedFromVersionId;
  const updateInstruction = onInstructionChange ?? setLocalInstruction;
  const markRefineStarted = onRefineStarted ?? setLocalRefinedFromVersionId;

  const generating = item.status === "generating" || item.status === "pending";
  const refining =
    busy ||
    (currentRefinedFromVersionId !== null &&
      item.status !== "failed" &&
      (generating || item.currentVersionId === currentRefinedFromVersionId));

  const instructionReady = currentInstruction.trim().length > 0;
  // A refine never interrupts the initial render. Once it is done, a fresh tweak
  // creates an independent one-image job from this item's current generated version.
  const canRegenerate = !refining && !generating && instructionReady;

  async function handleRegenerate() {
    if (!canRegenerate) return;
    const startedFrom = item.currentVersionId;
    const ok = await run("review.regenerate_error", () =>
      regenerateItem(item.id, {
        instruction: currentInstruction.trim() || undefined,
      }),
    );
    if (ok) {
      markRefineStarted(startedFrom);
      onChanged();
    }
  }

  async function handleDiscard() {
    if (busy) return;
    if (!(await confirm({ title: t("review.discard_confirm") }))) return;
    const ok = await run("review.discard_error", () => deleteItem(item.id));
    if (ok) {
      onClose();
      onChanged();
    }
  }

  // Prefer plan-derived axis:value coverage over a bare stored value like "standing".
  const title =
    coverageLabel?.trim() || item.label?.trim() || item.slotId || t("review.untitled_item");

  return (
    <Panel
      title={title}
      actions={
        <Button variant="ghost" size="md" className="min-h-(--control-height) min-w-(--control-height) px-0" aria-label={t("review.close_drawer")} onClick={onClose}>
          <X aria-hidden size={20} />
        </Button>
      }
      media={
        item.url ? (
          // No fixed ratio here: the drawer is where the render is judged, and a square
          // frame letterboxed every portrait dataset image between two bars. The grid still
          // uses Thumb, where a uniform ratio is what stops the tiles reflowing.
          <a
            href={item.url}
            target="_blank"
            rel="noreferrer"
            className="block overflow-hidden rounded-1 border border-border bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            aria-label={t("review.open_full_size", { label: title })}
          >
            <img
              src={item.url}
              alt={title}
              className="block h-auto max-h-[calc(var(--spacing-6)*5)] w-full object-contain"
            />
          </a>
        ) : (
          <Thumb ratio="square" tone="plain" className="h-[calc(var(--spacing-6)*3.75)]" />
        )
      }
    >
      <p className="m-0 text-caption text-muted-foreground">
        {item.slotId ? <span className="font-mono">{item.slotId}</span> : null}
        {item.slotId ? " · " : null}
        {formatDateTime(item.updatedAt)}
      </p>

      {item.status === "failed" && item.error ? (
        <p className="m-0 text-caption text-destructive">{item.error}</p>
      ) : null}

      {/* The instruction stays on screen, disabled, for as long as the refine it started
          is running — it is the only record of what was asked for. */}
      <Field label={t("review.tweak_label")}>
        <Textarea
          rows={3}
          value={currentInstruction}
          disabled={refining}
          onChange={(event) => updateInstruction(event.target.value)}
        />
      </Field>

      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="primary"
          onClick={() => void handleRegenerate()}
          disabled={!canRegenerate}
        >
          {refining ? t("review.regenerating") : t("review.refine")}
        </Button>
        <Button size="sm" variant="danger" disabled={busy} onClick={() => void handleDiscard()}>
          {t("review.discard")}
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
