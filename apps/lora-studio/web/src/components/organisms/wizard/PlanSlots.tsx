import { RotateCcw, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

import { Badge } from "@/components/atoms/Badge";
import { Button } from "@/components/atoms/Button";
import { HelpText } from "@/components/atoms/HelpText";
import { SkeletonLine } from "@/components/atoms/Skeleton";
import { Textarea } from "@/components/atoms/Textarea";
import { Thumb } from "@/components/atoms/Thumb";
import { Banner } from "@/components/molecules/Banner";
import {
  DataTable,
  TableBody,
  TableCell,
  TableHeaderCell,
} from "@/components/molecules/DataTable";
import { t } from "@/i18n";
import { cn } from "@/lib/cn";
import type { PlanSlot, Reference } from "@/services/workflows";

/**
 * Dataset skeleton as a table: slot id, label, full instruction.
 * When `loading`, only the instruction column shows skeletons.
 * Reuse slots (no edit needed) show a clear badge instead of a blank box.
 */
export function PlanSlots({
  slots,
  references,
  onCommit,
  onSetSkipped,
  onRegenerate,
  busySlotId = null,
  disabled = false,
  loading = false,
}: {
  slots: PlanSlot[];
  /** The workflow's reference images — the Source column shows the one a slot edits. */
  references: Reference[];
  onCommit: (slotId: string, instruction: string) => void;
  /** Overrules the planner: true drops the slot, false keeps it. */
  onSetSkipped?: (slotId: string, skipped: boolean) => void;
  onRegenerate?: (slotId: string) => void;
  /** The one slot with a request in flight — its own controls show the wait. */
  busySlotId?: string | null;
  disabled?: boolean;
  loading?: boolean;
}) {
  // Skipped rows sink below the ones that will be rendered, and only a renderable row
  // takes a number — the reviewer reads the list as "these N images, then the discards".
  // The numbering is presentational: `slotId` stays the stable key the plan, the dataset
  // items and every later regenerate are matched on.
  const ordered = [...slots.filter((slot) => !slot.skipped), ...slots.filter((slot) => slot.skipped)];
  const displayNumber = new Map(
    ordered
      .filter((slot) => !slot.skipped)
      .map((slot, index) => [slot.slotId, `S${String(index + 1).padStart(2, "0")}`]),
  );

  // A slot names its source by id; a placeholder plan (no ids yet) only knows the
  // position, so both ways in are indexed.
  const referenceById = new Map(references.map((reference) => [reference.id, reference]));
  const referenceByPosition = new Map(
    references.map((reference) => [reference.position, reference]),
  );

  return (
    <DataTable className="min-w-(--table-min-width-lg)">
      <thead>
        <tr>
          <TableHeaderCell className="w-(--table-col-xs)">{t("plan.slot_col_id")}</TableHeaderCell>
          <TableHeaderCell className="w-(--table-col-lg)">{t("plan.slot_col_label")}</TableHeaderCell>
          <TableHeaderCell className="w-(--table-col-sm)">{t("plan.slot_col_source")}</TableHeaderCell>
          <TableHeaderCell>{t("plan.slot_col_instruction")}</TableHeaderCell>
          <TableHeaderCell className="w-(--table-col-sm)">{t("plan.slot_col_actions")}</TableHeaderCell>
        </tr>
      </thead>
      <TableBody>
        {ordered.map((slot) => (
          <SlotRow
            key={slot.slotId}
            slot={slot}
            displayNumber={displayNumber.get(slot.slotId) ?? null}
            reference={
              (slot.sourceReferenceId ? referenceById.get(slot.sourceReferenceId) : undefined) ??
              (slot.sourceReferencePosition !== null
                ? referenceByPosition.get(slot.sourceReferencePosition)
                : undefined) ??
              null
            }
            onCommit={onCommit}
            onSetSkipped={onSetSkipped}
            onRegenerate={onRegenerate}
            busy={busySlotId === slot.slotId}
            disabled={disabled || loading}
            loading={loading}
          />
        ))}
      </TableBody>
    </DataTable>
  );
}

function SlotRow({
  slot,
  displayNumber,
  reference,
  onCommit,
  onSetSkipped,
  onRegenerate,
  busy,
  disabled,
  loading,
}: {
  slot: PlanSlot;
  /** Null for a skipped row — a discard does not consume a slot number. */
  displayNumber: string | null;
  reference: Reference | null;
  onCommit: (slotId: string, instruction: string) => void;
  onSetSkipped?: (slotId: string, skipped: boolean) => void;
  onRegenerate?: (slotId: string) => void;
  busy: boolean;
  disabled: boolean;
  loading: boolean;
}) {
  const [instruction, setInstruction] = useState(slot.instruction ?? "");
  const isReuse = slot.operation === "reuse" || !instruction.trim();

  // Keep local draft in step when the plan regenerates under us.
  useEffect(() => {
    // The prop is the server-owned source of truth; reset the local draft when it changes.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setInstruction(slot.instruction ?? "");
  }, [slot.slotId, slot.instruction]);

  return (
    <tr className={cn(slot.handEdited && !slot.skipped && "bg-primary-subtle", slot.skipped && "opacity-60")}>
      <TableCell className="align-top font-mono text-caption text-muted-foreground">
        <span className="inline-flex flex-wrap items-center gap-1">
          {displayNumber ?? "—"}
          {slot.skipped ? <Badge intent="neutral">{t("plan.slot_skipped")}</Badge> : null}
          {slot.handEdited && !slot.skipped ? (
            <Badge intent="info">{t("plan.slot_hand_edited")}</Badge>
          ) : null}
          {isReuse && !slot.skipped && !loading ? (
            <Badge intent="neutral">{t("plan.slot_reuse")}</Badge>
          ) : null}
        </span>
      </TableCell>
      <TableCell className="align-top text-200 font-medium">{slot.label}</TableCell>
      <TableCell className="align-top text-caption text-muted-foreground">
        {reference ? (
          // The reference itself reads faster than its number — the whole point of the
          // column is "which photo is this slot editing?".
          <Thumb ratio="square" tone="plain" className="w-(--table-col-xs)">
            <img
              src={reference.thumbnailUrl ?? reference.url}
              alt={t("plan.slot_source_alt", { position: slot.sourceReferencePosition ?? reference.position })}
              className="absolute inset-0 h-full w-full object-contain"
            />
          </Thumb>
        ) : (
          t("plan.slot_source_unknown")
        )}
      </TableCell>
      <TableCell className="align-top">
        {slot.skipped ? (
          // No textarea: a pruned combination has nothing to instruct. The reason is the
          // whole content of the cell, so the reviewer can judge whether the call was right.
          <HelpText>{slot.skipReason ?? t("plan.slot_skipped_help")}</HelpText>
        ) : slot.needsInstruction && !loading ? (
          <Banner intent="bad" className="grid gap-2 rounded-1 p-2">
            <p className="m-0 text-caption">{t("plan.slot_unanswered")}</p>
          </Banner>
        ) : loading ? (
          <div aria-busy="true" className="grid gap-1">
            <SkeletonLine className="h-3 w-full" />
            <SkeletonLine className="h-3 w-4/5" />
            <SkeletonLine className="h-3 w-3/5" />
          </div>
        ) : (
          <div className="grid gap-1">
            <Textarea
              rows={3}
              value={instruction}
              disabled={disabled}
              placeholder={isReuse ? t("plan.slot_reuse_placeholder") : undefined}
              aria-label={t("plan.slot_input_label", { slot: slot.slotId })}
              onChange={(event) => setInstruction(event.target.value)}
              onBlur={() => {
                const next = instruction.trim();
                if (next && next !== (slot.instruction ?? "").trim()) {
                  onCommit(slot.slotId, next);
                }
              }}
            />
            {isReuse ? <HelpText>{t("plan.slot_reuse_help")}</HelpText> : null}
          </div>
        )}
      </TableCell>
      <TableCell className="align-top">
        {loading ? null : (
          <div className="grid justify-items-start gap-1">
            {slot.needsInstruction && onRegenerate ? (
              <Button
                variant="secondary"
                size="sm"
                disabled={disabled || busy}
                onClick={() => onRegenerate(slot.slotId)}
              >
                {busy ? t("plan.slot_regenerating") : t("plan.slot_regenerate")}
              </Button>
            ) : null}
            {onSetSkipped ? (
              <Button
                variant="ghost"
                size="sm"
                disabled={disabled || busy}
                aria-label={
                  slot.skipped
                    ? t("plan.slot_restore_aria", { slot: slot.label })
                    : t("plan.slot_skip_aria", { slot: slot.label })
                }
                onClick={() => onSetSkipped(slot.slotId, !slot.skipped)}
              >
                {slot.skipped ? (
                  <RotateCcw className="size-(--icon-size-sm)" aria-hidden />
                ) : (
                  <Trash2 className="size-(--icon-size-sm)" aria-hidden />
                )}
              </Button>
            ) : null}
            {slot.skipOverride ? (
              <HelpText>
                {slot.skipOverride === "skip" ? t("plan.slot_override_skip") : t("plan.slot_override_keep")}
              </HelpText>
            ) : null}
          </div>
        )}
      </TableCell>
    </tr>
  );
}
