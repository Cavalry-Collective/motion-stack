import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";

import { Button } from "@/components/atoms/Button";
import { Inset } from "@/components/atoms/Inset";
import { StatusPill } from "@/components/atoms/StatusPill";
import { Textarea } from "@/components/atoms/Textarea";
import { useConfirm } from "@/components/molecules/ConfirmDialog";
import { Field } from "@/components/molecules/Field";
import { Panel } from "@/components/molecules/Panel";
import { Sheet } from "@/components/molecules/Sheet";
import { t } from "@/i18n";
import { cn } from "@/lib/cn";
import { errorMessage } from "@/lib/error-message";
import { listJobs } from "@/services/jobs";
import type { Job } from "@/services/jobs";
import { refineReference } from "@/services/workflows";
import type { Reference } from "@/services/workflows";

/**
 * The reference photo's side panel, in the same shape as a dataset image
 * (ImageDrawer): the photo, then one optional change in a quiet card, then Refine.
 * The result replaces this photo. Remove sits in the same footer as Review.
 */
export function ReferenceDrawer({
  reference,
  asSheet,
  onClose,
  onReplaced,
  onRemove,
}: {
  reference: Reference;
  asSheet: boolean;
  onClose: () => void;
  /** The edited photo is stored. Reload the LoRA so the tile shows it. */
  onReplaced: () => Promise<void>;
  /** Removes this photo. The caller confirms, as the tile's Remove does. */
  onRemove: () => void;
}) {
  const { confirm } = useConfirm();
  const [draft, setDraft] = useState("");
  const [sent, setSent] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLElement>(null);
  const replacedRef = useRef(onReplaced);
  useEffect(() => {
    replacedRef.current = onReplaced;
  });
  const label = t("references.edit_photo", { position: reference.position });
  const refining = sent !== null;

  useEffect(() => {
    if (asSheet) return;
    rootRef.current?.focus();
  }, [reference.id, asSheet]);

  useEffect(() => {
    if (!jobId) return;
    let stopped = false;
    const look = async () => {
      const jobs = await listJobs(reference.workflowId).catch(() => null);
      if (stopped || !jobs) return;
      const job = jobs.find((each) => each.id === jobId);
      if (!job || job.status === "queued" || job.status === "running") return;
      setJobId(null);
      setSent(null);
      if (job.status === "succeeded") {
        setDraft("");
        await replacedRef.current();
        return;
      }
      setError(job.error || t("references.refine_error"));
    };
    void look();
    const timer = setInterval(() => void look(), 2000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [jobId, reference.workflowId]);

  async function close() {
    if (draft.trim() && !refining) {
      const discard = await confirm({
        title: t("dataset.discard_typed_confirm"),
        body: t("dialog.discard_body"),
        confirmLabel: t("dataset.discard"),
      });
      if (!discard) return;
    }
    onClose();
  }

  // Escape closes, except inside a text field, where it belongs to the field.
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  });
  useEffect(() => {
    const root = rootRef.current;
    if (!root || asSheet) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || inTextField(event.target)) return;
      event.stopPropagation();
      void closeRef.current();
    };
    root.addEventListener("keydown", onKeyDown);
    return () => root.removeEventListener("keydown", onKeyDown);
  }, [asSheet]);

  async function refine() {
    const text = draft.trim();
    if (!text || refining) return;
    setError(null);
    setSent(text);
    // The button disables itself, which would drop focus to the page.
    if (!asSheet) rootRef.current?.focus();
    try {
      const job: Job = await refineReference(reference.id, text);
      setJobId(job.id);
    } catch (cause) {
      setSent(null);
      setError(errorMessage(cause, "references.refine_error"));
    }
  }

  const closeButton = (
    <Button variant="ghost" size="sm" aria-label={t("dataset.close")} onClick={() => void close()}>
      <X className="size-(--icon-size-sm)" aria-hidden />
    </Button>
  );

  const media = (
    <a
      href={reference.url}
      target="_blank"
      rel="noreferrer"
      className="relative mx-auto block w-fit max-w-full overflow-hidden rounded-1 border border-border bg-muted"
    >
      <img
        src={reference.url}
        alt={label}
        className={cn(
          "block h-auto w-auto max-w-full object-contain",
          asSheet ? "max-h-[calc(var(--spacing-6)*2)]" : "max-h-[calc(var(--spacing-6)*5)]",
        )}
      />
      {refining ? (
        <span className="absolute top-[0px] right-[0px] bottom-[0px] left-[0px] grid place-items-center bg-scrim">
          <StatusPill>{t("review.status_refining")}</StatusPill>
        </span>
      ) : null}
    </a>
  );

  const form = (
    <div className="grid gap-3">
      <Inset className="grid gap-2">
        <Field label={t("references.change_label")} optional hint={t("references.change_hint")}>
          <Textarea
            rows={2}
            value={draft}
            placeholder={t("references.change_placeholder")}
            disabled={refining}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
              event.preventDefault();
              if (draft.trim() && !refining) void refine();
            }}
          />
        </Field>
        <div>
          <Button size="sm" variant="primary" disabled={!draft.trim() || refining} onClick={() => void refine()}>
            {t("review.refine")}
          </Button>
        </div>
        {refining && sent ? (
          <p role="status" className="m-0 text-caption text-muted-foreground">
            {t("references.refining_status", { text: sent })}
          </p>
        ) : null}
        {error ? <p className="m-0 text-caption text-destructive">{error}</p> : null}
      </Inset>
    </div>
  );

  const actionBar = (
    <div
      className={cn(
        "grid shrink-0 gap-2 border-t border-border bg-card",
        "mx-[calc(-1*var(--box-padding-lg))] px-(--box-padding-lg) pt-3",
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="danger" className="ml-auto" disabled={refining} onClick={onRemove}>
          {t("references.remove")}
        </Button>
      </div>
    </div>
  );

  if (asSheet) {
    return (
      <Sheet
        open
        title={label}
        actions={closeButton}
        media={media}
        footer={actionBar}
        onClose={() => void close()}
        onEscapeKeyDown={(event) => {
          if (inTextField(event.target)) event.preventDefault();
        }}
      >
        {form}
      </Sheet>
    );
  }

  return (
    <Panel
      ref={rootRef}
      tabIndex={-1}
      role="region"
      aria-label={label}
      className="outline-none"
      title={label}
      actions={closeButton}
      media={media}
      footer={actionBar}
    >
      {form}
    </Panel>
  );
}

function inTextField(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && Boolean(target.closest("textarea, input"));
}
