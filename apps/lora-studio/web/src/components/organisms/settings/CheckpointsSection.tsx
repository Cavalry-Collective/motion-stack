import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";

import { Badge } from "@/components/atoms/Badge";
import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { Input } from "@/components/atoms/Input";
import { MachineName } from "@/components/atoms/MachineName";
import { Select } from "@/components/atoms/Select";
import { SkeletonLine } from "@/components/atoms/Skeleton";
import { Textarea } from "@/components/atoms/Textarea";
import { ActionError } from "@/components/molecules/ActionError";
import { CheckRow } from "@/components/molecules/CheckRow";
import { useConfirm } from "@/components/molecules/ConfirmDialog";
import { Dialog, DialogClose } from "@/components/molecules/Dialog";
import { ErrorState } from "@/components/molecules/ErrorState";
import { Field } from "@/components/molecules/Field";
import { SectionHead } from "@/components/molecules/SectionHead";
import { SegmentedControl } from "@/components/molecules/SegmentedControl";
import { t } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { cn } from "@/lib/cn";
import { errorCorrelationId, errorMessage } from "@/lib/error-message";
import { useResource } from "@/lib/use-resource";
import { runViewTransition } from "@/lib/view-transition";
import { ApiError } from "@/services/api-error";
import {
  FAMILIES,
  createCheckpoint,
  deleteCheckpoint,
  listCatalogueCheckpoints,
  updateCheckpoint,
} from "@/services/training";
import type { CatalogueCheckpoint, CheckpointInput, Family } from "@/services/training";

import {
  checkpointDraftErrors,
  draftFromCheckpoint,
  inputFromDraft,
  isCheckpointDraftDirty,
  slugFromDisplay,
} from "./checkpoints-model";
import type { CheckpointDraft, CheckpointDraftField, SourceKind } from "./checkpoints-model";

const FAMILY_LABEL_KEY: Record<Family, MessageKey> = {
  sdxl: "settings.family_sdxl",
  flux: "settings.family_flux",
  krea: "settings.family_krea",
};

type Editing = { mode: "create" } | { mode: "edit"; checkpoint: CatalogueCheckpoint } | null;

/** A checkpoint just added or deleted, waiting for the reloaded list to include or drop it. */
type Landing = { id: string; kind: "added" | "removed" };

/**
 * A view-transition name for a checkpoint row or family heading. A name must be a CSS
 * identifier, and ids may hold dots, so every character outside [a-z0-9-] becomes its
 * code; "_" is encoded too, so two ids never share a name.
 */
function transitionName(prefix: string, id: string): string {
  return `${prefix}-${id.replace(/[^a-z0-9-]/gi, (character) => `_${character.charCodeAt(0)}`)}`;
}

function transitionStyle(name: string): CSSProperties {
  return { "--checkpoint-row-name": name } as CSSProperties;
}

/**
 * Settings → Checkpoints (specs/014-checkpoint-catalogue): the base checkpoints this
 * instance trains on, grouped by family. Changes save at once, outside the page's Save
 * bar, like Workers.
 */
export function CheckpointsSection() {
  const load = useCallback((signal: AbortSignal) => listCatalogueCheckpoints({ signal }), []);
  const { status, data, error, isRefreshing, reload } = useResource(load);
  const [editing, setEditing] = useState<Editing>(null);
  const [deleteError, setDeleteError] = useState<unknown>(null);
  const { confirm } = useConfirm();
  const addRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // A saved or deleted checkpoint swaps the list inside a view transition, so the new
  // row is set into its family and the rows around it slide (styles/globals.css). Until
  // the reloaded list holds the change, the list keeps drawing the one it had.
  const [landing, setLanding] = useState<Landing | null>(null);
  const [drawn, setDrawn] = useState(data);
  const [added, setAdded] = useState<string | null>(null);
  const arrived =
    landing !== null &&
    data !== null &&
    data !== drawn &&
    data.some((checkpoint) => checkpoint.id === landing.id) === (landing.kind === "added");
  if (data !== drawn && !arrived) setDrawn(data);
  useEffect(() => {
    if (!arrived) return;
    const transition = runViewTransition(() => {
      setDrawn(data);
      setLanding(null);
      if (landing.kind === "added") setAdded(landing.id);
    });
    if (landing.kind !== "added") return;
    // Scrolled to once the rows have landed, so the page does not move under the motion.
    const reveal = () => {
      const row = listRef.current?.querySelector<HTMLElement>(`[data-checkpoint-id="${landing.id}"]`);
      if (typeof row?.scrollIntoView !== "function") return;
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
      row.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
    };
    if (transition) void transition.finished.then(reveal, reveal);
    else reveal();
  }, [arrived, data, landing]);
  const addedCheckpoint = added ? drawn?.find((checkpoint) => checkpoint.id === added) : undefined;

  async function handleDelete(checkpoint: CatalogueCheckpoint) {
    setDeleteError(null);
    const confirmed = await confirm({
      title: t("checkpoints.delete_title", { name: checkpoint.display }),
      body: t("checkpoints.delete_body"),
      confirmLabel: t("checkpoints.delete"),
    });
    if (!confirmed) return;
    try {
      await deleteCheckpoint(checkpoint.id);
      setLanding({ id: checkpoint.id, kind: "removed" });
      reload();
    } catch (cause) {
      setDeleteError(cause);
    }
  }

  return (
    <Card className="grid gap-4">
      <SectionHead
        as="h2"
        title={t("checkpoints.title")}
        trail={
          <Button ref={addRef} size="sm" onClick={() => setEditing({ mode: "create" })}>
            {t("checkpoints.add")}
          </Button>
        }
      />
      <p className="m-0 text-200 text-muted-foreground">{t("checkpoints.intro")}</p>

      {deleteError ? <ActionError error={deleteError} fallbackKey="checkpoints.delete_error" /> : null}

      {status === "error" ? (
        <ErrorState
          title={errorMessage(error, "checkpoints.load_error")}
          correlationId={errorCorrelationId(error)}
          onRetry={reload}
          retrying={isRefreshing}
        />
      ) : drawn === null ? (
        <div className="grid gap-2" aria-busy="true">
          <SkeletonLine className="w-[12rem]" />
          <SkeletonLine className="w-[20rem]" />
          <SkeletonLine className="w-[16rem]" />
        </div>
      ) : (
        <div ref={listRef} className="grid gap-4">
          {FAMILIES.map((family) => (
            <FamilyGroup
              key={family}
              family={family}
              checkpoints={drawn.filter((checkpoint) => checkpoint.family === family)}
              addedId={added}
              onEdit={(checkpoint) => setEditing({ mode: "edit", checkpoint })}
              onDelete={(checkpoint) => void handleDelete(checkpoint)}
            />
          ))}
        </div>
      )}
      {addedCheckpoint ? (
        <p role="status" className="sr-only">
          {t("checkpoints.added", { name: addedCheckpoint.display })}
        </p>
      ) : null}

      {editing ? (
        <CheckpointDialog
          editing={editing}
          onClose={() => setEditing(null)}
          onSaved={(saved) => {
            if (editing.mode === "create") setLanding({ id: saved.id, kind: "added" });
            setEditing(null);
            reload();
          }}
        />
      ) : null}
    </Card>
  );
}

function FamilyGroup({
  family,
  checkpoints,
  addedId,
  onEdit,
  onDelete,
}: {
  family: Family;
  checkpoints: CatalogueCheckpoint[];
  /** The checkpoint just added, marked for a moment so the eye finds it. */
  addedId: string | null;
  onEdit: (checkpoint: CatalogueCheckpoint) => void;
  onDelete: (checkpoint: CatalogueCheckpoint) => void;
}) {
  return (
    <section className="grid gap-2" aria-label={t(FAMILY_LABEL_KEY[family])}>
      <h3
        className="m-0 text-200 font-semibold"
        data-checkpoint-row
        style={transitionStyle(transitionName("checkpoint-family", family))}
      >
        {t(FAMILY_LABEL_KEY[family])}
      </h3>
      {checkpoints.length === 0 ? (
        <p className="m-0 text-caption text-muted-foreground">{t("checkpoints.family_empty")}</p>
      ) : (
        <ul className="m-0 grid list-none gap-2 p-0">
          {checkpoints.map((checkpoint) => (
            <li
              key={checkpoint.id}
              data-checkpoint-row
              data-checkpoint-id={checkpoint.id}
              style={transitionStyle(transitionName("checkpoint", checkpoint.id))}
              className={cn(
                "relative isolate flex flex-wrap items-start gap-3 rounded-2 border border-border p-3",
                // A neutral mark behind the new row: held, then faded (never red).
                checkpoint.id === addedId &&
                  "after:pointer-events-none after:absolute after:inset-[0px] after:-z-1 after:rounded-2 after:border-(length:--border-2) after:border-border-strong after:bg-accent after:content-[''] after:animate-mark-fade",
              )}
            >
              <div className="grid min-w-[0px] flex-1 gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-200 font-medium">{checkpoint.display}</span>
                  {checkpoint.base ? <Badge intent="info">{t("checkpoints.base")}</Badge> : null}
                </div>
                <MachineName value={checkpoint.id} className="text-caption text-muted-foreground" />
                <MachineName
                  value={checkpoint.hfRepo ?? checkpoint.downloadUrl ?? ""}
                  className="text-caption text-muted-foreground"
                />
                {checkpoint.note ? <span className="text-caption text-muted-foreground">{checkpoint.note}</span> : null}
                {checkpoint.pageUrl ? (
                  <a
                    className="justify-self-start text-caption text-link"
                    href={checkpoint.pageUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {t("checkpoints.open_page")}
                  </a>
                ) : null}
              </div>
              <div className="flex flex-none gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t("checkpoints.edit_named", { name: checkpoint.display })}
                  onClick={() => onEdit(checkpoint)}
                >
                  {t("checkpoints.edit")}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  aria-label={t("checkpoints.delete_named", { name: checkpoint.display })}
                  onClick={() => onDelete(checkpoint)}
                >
                  {t("checkpoints.delete")}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const FIELD_ERROR_KEY: Record<CheckpointDraftField, Partial<Record<string, MessageKey>>> = {
  id: { required: "checkpoints.id_required", pattern: "checkpoints.id_invalid", taken: "checkpoints.id_taken" },
  display: { required: "checkpoints.display_required" },
  source: {
    required: "checkpoints.source_required",
    https: "checkpoints.download_url_https",
    invalid: "checkpoints.source_invalid",
  },
  page_url: { https: "checkpoints.page_url_invalid" },
};

/** The fields in the order the dialog shows them, so a failed save focuses the topmost. */
const FIELD_ORDER: CheckpointDraftField[] = ["display", "id", "source", "page_url"];

function CheckpointDialog({
  editing,
  onClose,
  onSaved,
}: {
  editing: Exclude<Editing, null>;
  onClose: () => void;
  onSaved: (saved: CatalogueCheckpoint) => void;
}) {
  const [initial] = useState<CheckpointDraft>(() =>
    draftFromCheckpoint(editing.mode === "edit" ? editing.checkpoint : null),
  );
  const [draft, setDraft] = useState<CheckpointDraft>(initial);
  // The id follows the name until the user types in the id box themselves.
  const [idFollowsName, setIdFollowsName] = useState(editing.mode === "create");
  const [touched, setTouched] = useState<ReadonlySet<CheckpointDraftField>>(new Set());
  const [submitted, setSubmitted] = useState(false);
  const [serverFieldErrors, setServerFieldErrors] = useState<Partial<Record<CheckpointDraftField, string>>>({});
  const [formError, setFormError] = useState<unknown>(null);
  const [pending, setPending] = useState(false);
  const fieldRefs = useRef<Partial<Record<CheckpointDraftField, HTMLElement | null>>>({});

  const isEdit = editing.mode === "edit";
  const errors = { ...checkpointDraftErrors(draft, { checkId: !isEdit }), ...serverFieldErrors };
  const shown = (field: CheckpointDraftField) => {
    const reason = errors[field];
    if (!reason || !(submitted || touched.has(field))) return undefined;
    const key = FIELD_ERROR_KEY[field][reason];
    return key ? t(key) : undefined;
  };

  function edit<K extends keyof CheckpointDraft>(key: K, value: CheckpointDraft[K], field?: CheckpointDraftField) {
    setDraft((current) => ({ ...current, [key]: value }));
    setFormError(null);
    if (field) {
      setServerFieldErrors((current) => {
        const next = { ...current };
        delete next[field];
        return next;
      });
    }
  }
  const touch = (field: CheckpointDraftField) => () => setTouched((current) => new Set(current).add(field));

  async function save() {
    if (pending) return;
    setSubmitted(true);
    const firstInvalid = FIELD_ORDER.find((field) => errors[field]);
    if (firstInvalid) {
      fieldRefs.current[firstInvalid]?.focus();
      return;
    }

    setPending(true);
    setFormError(null);
    const input: CheckpointInput = inputFromDraft(draft);
    try {
      const saved = isEdit
        ? await updateCheckpoint(editing.checkpoint.id, input)
        : await createCheckpoint({ ...input, id: draft.id.trim() });
      onSaved(saved);
    } catch (cause) {
      setPending(false);
      if (cause instanceof ApiError && cause.code === "CHECKPOINT_EXISTS") {
        setServerFieldErrors({ id: "taken" });
        fieldRefs.current.id?.focus();
      } else if (cause instanceof ApiError && cause.code === "CHECKPOINT_SOURCE_INVALID") {
        setServerFieldErrors({ source: "invalid" });
        fieldRefs.current.source?.focus();
      } else {
        setFormError(cause);
      }
    }
  }

  const sourceOptions: { value: SourceKind; label: string }[] = [
    { value: "hf_repo", label: t("checkpoints.source_hf") },
    { value: "download_url", label: t("checkpoints.source_url") },
  ];

  return (
    <Dialog
      open
      onClose={onClose}
      dirty={isCheckpointDraftDirty(draft, initial)}
      discardTitle={isEdit ? undefined : t("checkpoints.discard_title")}
      onSubmit={() => void save()}
      title={isEdit ? t("checkpoints.edit_title", { name: editing.checkpoint.display }) : t("checkpoints.add_title")}
      actions={
        <>
          <DialogClose asChild>
            <Button>{t("dialog.cancel")}</Button>
          </DialogClose>
          <Button type="submit" variant="primary" busy={pending} reserveSpinner>
            {isEdit ? t("checkpoints.save") : t("checkpoints.add")}
          </Button>
        </>
      }
    >
      <div className="grid gap-3">
        <Field label={t("checkpoints.display_label")} error={shown("display")}>
          <Input
            ref={(element) => {
              fieldRefs.current.display = element;
            }}
            value={draft.display}
            invalid={shown("display") !== undefined}
            onBlur={touch("display")}
            onChange={(event) => {
              const display = event.target.value;
              edit("display", display);
              if (idFollowsName) edit("id", slugFromDisplay(display), "id");
            }}
          />
        </Field>
        {isEdit ? null : (
          <Field
            label={t("checkpoints.id_label")}
            help={t("checkpoints.id_help")}
            hint={t("checkpoints.id_hint")}
            error={shown("id")}
          >
            <Input
              ref={(element) => {
                fieldRefs.current.id = element;
              }}
              value={draft.id}
              autoComplete="off"
              spellCheck={false}
              invalid={shown("id") !== undefined}
              // An id made from the name says nothing wrong until a save asks for it.
              onBlur={idFollowsName ? undefined : touch("id")}
              onChange={(event) => {
                setIdFollowsName(false);
                edit("id", event.target.value, "id");
              }}
            />
          </Field>
        )}
        <Field label={t("checkpoints.family_label")}>
          <Select
            value={draft.family}
            disabled={isEdit && editing.checkpoint.base}
            onChange={(event) => edit("family", event.target.value as Family)}>
            {FAMILIES.map((family) => (
              <option key={family} value={family}>
                {t(FAMILY_LABEL_KEY[family])}
              </option>
            ))}
          </Select>
        </Field>
        <SegmentedControl
          className="justify-self-start"
          label={t("checkpoints.source_label")}
          options={sourceOptions}
          value={draft.sourceKind}
          onValueChange={(next) => edit("sourceKind", next, "source")}
        />
        <Field
          label={draft.sourceKind === "hf_repo" ? t("checkpoints.hf_repo_label") : t("checkpoints.download_url_label")}
          help={draft.sourceKind === "hf_repo" ? t("checkpoints.hf_repo_help") : t("checkpoints.download_url_help")}
          error={shown("source")}
        >
          <Input
            ref={(element) => {
              fieldRefs.current.source = element;
            }}
            value={draft.source}
            autoComplete="off"
            spellCheck={false}
            invalid={shown("source") !== undefined}
            onBlur={touch("source")}
            onChange={(event) => edit("source", event.target.value, "source")}
          />
        </Field>
        <Field label={t("checkpoints.page_url_label")} optional error={shown("page_url")}>
          <Input
            ref={(element) => {
              fieldRefs.current.page_url = element;
            }}
            value={draft.pageUrl}
            inputMode="url"
            autoComplete="off"
            invalid={shown("page_url") !== undefined}
            onBlur={touch("page_url")}
            onChange={(event) => edit("pageUrl", event.target.value)}
          />
        </Field>
        <Field label={t("checkpoints.note_label")} optional>
          <Textarea rows={2} value={draft.note} onChange={(event) => edit("note", event.target.value)} />
        </Field>
        <CheckRow
          label={t("checkpoints.base_label")}
          checked={draft.base}
          // The base can only move to another checkpoint, never be cleared.
          disabled={isEdit && editing.checkpoint.base}
          onChange={(event) => edit("base", event.target.checked)}
        />
        {isEdit && editing.checkpoint.base ? (
          <p className="m-0 text-caption text-muted-foreground">{t("checkpoints.base_locked")}</p>
        ) : null}
        {formError ? <ActionError error={formError} fallbackKey="checkpoints.save_error" /> : null}
      </div>
    </Dialog>
  );
}
