import { useState } from "react";

import { Badge } from "@/components/atoms/Badge";
import { RenameActions } from "@/components/molecules/RenameActions";
import { t } from "@/i18n";
import { cn } from "@/lib/cn";
import { workflowFamilyLabel, workflowTypeLabel } from "@/lib/workflow-labels";
import { updateWorkflow } from "@/services/workflows";
import type { Workflow, WorkflowFamily, WorkflowType } from "@/services/workflows";

import { SavedIndicator } from "../wizard/WizardShell";
import type { SaveState } from "../wizard/WizardShell";

/**
 * At least one Badge tall, so the line keeps its height before the LoRA (and its badges)
 * exist and the stage under it does not move when they arrive. Shared with the loading
 * placeholder for the same reason.
 */
export const CONTEXT_ROW_MIN_HEIGHT =
  "min-h-[calc(var(--text-100)*var(--leading-tight)+var(--spacing-1)*2+var(--border-1)*2)]";

type HeaderWorkflow = { id: string; name: string; type: WorkflowType; family: WorkflowFamily | null };

/** The trained checkpoint's name, shown beside the type and model once training succeeded. */
export function trainedCheckpointLabel(workflow: {
  trained: boolean;
  // Optional: a LoRA stored by an older build, or handed over in navigation state, has none.
  targets?: { checkpointId: string; checkpointDisplay: string | null }[];
}): string | null {
  const [target] = workflow.targets ?? [];
  return workflow.trained && target ? (target.checkpointDisplay ?? target.checkpointId) : null;
}

/**
 * The studio's context line (design/studio-redesign.html `.crumbs`): the LoRA's name,
 * editable in place, then its type and model and the save state. Enter or the tick
 * saves; Escape or the cross puts the old name back; clicking away keeps the edit open. The way back to Your LoRAs is the stage
 * rail's, which shows at every size, so it is not repeated here.
 *
 * On the new-LoRA screen (`workflow` null) the row draws at the same height with a
 * plain "New LoRA", so nothing moves when the first save creates the LoRA.
 */
export function StudioHeader({
  workflow,
  saveState,
  setSaveState,
  applyWorkflow,
  checkpoint = null,
  className,
}: {
  workflow: HeaderWorkflow | null;
  checkpoint?: string | null;
  className?: string;
  saveState: SaveState;
  setSaveState: (state: SaveState) => void;
  applyWorkflow: (updated: Workflow) => void;
}) {
  // On a phone "Saving…" and "Saved" sit in space the row keeps for them at the end of
  // its first line, so the stage under it never moves when they come and go. A failed
  // save is longer and rarer; it takes a line of its own.
  const inReservedSpace = saveState !== "error";
  return (
    <div
      className={cn(
        "relative flex flex-wrap items-center gap-x-3 gap-y-2 max-sm:pr-[calc(var(--spacing-6)*1.25)]",
        CONTEXT_ROW_MIN_HEIGHT,
        className,
      )}
    >
      <nav aria-label={t("studio.breadcrumb_label")} className="flex max-w-full min-w-[0px] items-center gap-2 text-200">
        {workflow ? (
          <NameField workflow={workflow} setSaveState={setSaveState} applyWorkflow={applyWorkflow} />
        ) : (
          <span className={cn("border border-transparent px-1 font-medium text-muted-foreground", NAME_BOX)}>
            {t("studio.new_lora")}
          </span>
        )}
      </nav>
      {workflow ? <Badge>{workflowTypeLabel(workflow.type)}</Badge> : null}
      {workflow?.family ? <Badge>{workflowFamilyLabel(workflow.family)}</Badge> : null}
      {checkpoint ? <Badge>{checkpoint}</Badge> : null}
      {/* empty:hidden: with nothing to say, the slot would still wrap onto its own line
          on a phone and push the stage down by a row gap. */}
      <span
        className={cn(
          "ml-auto empty:hidden",
          inReservedSpace &&
            "max-sm:absolute max-sm:top-[0px] max-sm:right-[0px] max-sm:flex max-sm:items-center max-sm:whitespace-nowrap",
          inReservedSpace && CONTEXT_ROW_MIN_HEIGHT,
        )}
      >
        <SavedIndicator state={saveState} />
      </span>
    </div>
  );
}

/**
 * The name's box, shared by the field and the "New LoRA" placeholder so they are the
 * same height: 44 px on a touch screen, like every other control.
 */
const NAME_BOX = "inline-flex items-center pointer-coarse:min-h-(--touch-target-min)";

/** One caption line, so the save state can come and go without moving what is under it. */
const SAVE_LINE = "min-h-[calc(var(--text-caption)*var(--leading-base))]";

/**
 * The same context at `lg` and up, where the stage rail is a column: the name, the
 * badges and the save state sit once under "Your LoRAs", so no stage starts with a line
 * repeating them above its title.
 *
 * On the new-LoRA screen (`workflow` null) it draws "New LoRA" at the same size, with
 * the badge row and the save line kept empty, so neither the rail nor the stage moves
 * when the first save creates the LoRA.
 */
export function RailContext({
  workflow,
  checkpoint,
  saveState,
  setSaveState,
  applyWorkflow,
}: {
  workflow: HeaderWorkflow | null;
  checkpoint: string | null;
  saveState: SaveState;
  setSaveState: (state: SaveState) => void;
  applyWorkflow: (updated: Workflow) => void;
}) {
  return (
    <div className="grid gap-2 px-2 pt-3">
      {workflow ? (
        <NameField workflow={workflow} setSaveState={setSaveState} applyWorkflow={applyWorkflow} className="text-300 font-semibold" />
      ) : (
        <span className={cn("border border-transparent px-1 text-300 font-semibold text-muted-foreground", NAME_BOX)}>
          {t("studio.new_lora")}
        </span>
      )}
      <div className={cn("flex flex-wrap gap-1", CONTEXT_ROW_MIN_HEIGHT)}>
        {workflow ? <Badge>{workflowTypeLabel(workflow.type)}</Badge> : null}
        {workflow?.family ? <Badge>{workflowFamilyLabel(workflow.family)}</Badge> : null}
        {checkpoint ? <Badge className="max-w-full truncate">{checkpoint}</Badge> : null}
      </div>
      <span className={cn("text-caption", SAVE_LINE)}>
        <SavedIndicator state={saveState} />
      </span>
    </div>
  );
}

function NameField({
  workflow,
  setSaveState,
  applyWorkflow,
  className,
}: {
  workflow: HeaderWorkflow;
  setSaveState: (state: SaveState) => void;
  applyWorkflow: (updated: Workflow) => void;
  className?: string;
}) {
  const [draft, setDraft] = useState(workflow.name);
  const [editedFrom, setEditedFrom] = useState(workflow.name);
  // A rename made elsewhere (another tab, a refresh) replaces the field's text, unless
  // the creator is in the middle of typing a different one.
  if (workflow.name !== editedFrom) {
    setEditedFrom(workflow.name);
    setDraft(workflow.name);
  }

  async function save() {
    const name = draft.trim();
    if (!name || name === workflow.name) {
      setDraft(workflow.name);
      return;
    }
    setSaveState("saving");
    try {
      applyWorkflow(await updateWorkflow(workflow.id, { name }));
      setSaveState("saved");
    } catch {
      setDraft(workflow.name);
      setSaveState("error");
    }
  }

  const editing = draft !== workflow.name;
  const cancel = () => setDraft(workflow.name);
  return (
    // flex-wrap: while the tick and cross show, they drop under a long name instead of
    // squeezing it, so the whole name stays readable as it is edited.
    <span className="inline-flex max-w-full min-w-[0px] flex-wrap items-center gap-1">
      <input
        aria-label={t("studio.name_label")}
        value={draft}
        // field-sizing fits the box to the name; `size` is the fallback where it is unsupported.
        size={Math.max(4, draft.length)}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") void save();
          if (event.key === "Escape") cancel();
        }}
        // Named so the LoRA's name carries across from Home and between stages. A long
        // name ends in an ellipsis instead of widening the page.
        className={cn(
          "field-sizing-content max-w-full min-w-[0px] rounded-1 border pointer-coarse:min-h-(--touch-target-min) border-transparent bg-transparent px-1 font-medium text-ellipsis text-foreground [view-transition-name:lora-name] hover:border-border-strong focus-visible:border-transparent",
          editing && "border-border-strong",
          className,
        )}
      />
      {editing ? <RenameActions onSave={() => void save()} onCancel={cancel} /> : null}
    </span>
  );
}
