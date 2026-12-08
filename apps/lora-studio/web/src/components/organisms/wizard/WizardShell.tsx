import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";

import { Badge } from "@/components/atoms/Badge";
import { StatusDot } from "@/components/atoms/StatusDot";
import { ErrorState } from "@/components/molecules/ErrorState";
import { Page } from "@/components/templates/Page";
import { RailLayout } from "@/components/templates/RailLayout";
import { t } from "@/i18n";
import { Link, useRouter } from "@/lib/navigation";
import { routes, segmentForWorkflowStep } from "@/lib/routes";
import type { WizardSegment } from "@/lib/routes";
import { workflowTypeLabel } from "@/lib/workflow-labels";
import { ApiError } from "@/services/api-error";
import { getWorkflow } from "@/services/workflows";
import type { Workflow, WorkflowDetail } from "@/services/workflows";

import { WizardLockProvider } from "./wizard-lock";
import { StepContentSkeleton, WizardShellSkeleton } from "./WizardShellSkeleton";
import { WizardStepper } from "./WizardStepper";
import { WizardSubStepper } from "./WizardSubStepper";
import {
  isSegmentReachable,
  isSegmentReadOnly,
  resolveWizardSegment,
  tabForSegment,
} from "./wizard-model";
import type { WizardProgress } from "./wizard-model";

export type SaveState = "idle" | "saving" | "saved" | "error";

export type WizardShellChildProps = {
  workflow: WorkflowDetail;
  refresh: () => Promise<void>;
  /**
   * Hands the shell a workflow a step has just written, so the shell's copy is current
   * before the step navigates. Without it a Next lands on the following step with the
   * shell still holding the pre-advance workflow, and the step guard has to be told by
   * a round trip that the step is now reachable — a wait the board spends as a
   * skeleton. Takes the PATCH's own response; the detail fields it doesn't carry
   * (references, plan, item counts) are kept from the workflow in hand and refreshed by
   * the revalidation the segment change starts anyway.
   */
  applyWorkflow: (updated: Workflow) => void;
  saveState: SaveState;
  setSaveState: (state: SaveState) => void;
  /** True on a step the workflow has already finished: it stays readable, but nothing
   * on it may be edited (see the shell's own note). */
  locked: boolean;
};

/**
 * The shared layout for every `/w/[id]/*` screen (specs/003-wrapper-ui/spec.md
 * "Wizard shell"): fetches the workflow once, applies the one step guard, and
 * renders the wf-context header, five-tab stepper and (where the tab has one) the
 * vertical sub-step rail around whatever the page renders as its content.
 *
 * A render-prop rather than plain children so a step guard's redirect can happen
 * before the page's own content (which assumes its prerequisites are met) ever
 * mounts.
 *
 * Nothing waits on the network that doesn't have to. The board mounts as soon as the
 * workflow in hand permits the step — the per-step fetch below is revalidation, not a
 * gate — and a step that advances the workflow hands the shell its own PATCH response
 * (`applyWorkflow`), so the next step is permitted the moment its URL is pushed. The
 * board only ever falls back to a skeleton when the workflow in hand does not permit
 * the step and the shell is still waiting to learn whether to redirect.
 */
export function WizardShell({
  workflowId,
  segment,
  children,
}: {
  workflowId: string;
  segment: WizardSegment;
  children: (props: WizardShellChildProps) => ReactNode;
}) {
  const router = useRouter();
  const [workflow, setWorkflow] = useState<WorkflowDetail | null>(null);
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  // Bumped to re-run the fetch effect on demand (children's post-mutation refetches,
  // the error state's retry). The fetch itself has to be the effect's own inline
  // function rather than a `useCallback` called from the effect — the latter trips
  // `react-hooks/set-state-in-effect` even with every setState call safely after an
  // `await`, since the compiler resolves `useCallback` through to the raw function;
  // a ref-stashed fetcher trips the sibling `react-hooks/refs` rule instead, since
  // `refresh` is handed to `children`, which runs during render.
  const [reloadToken, setReloadToken] = useState(0);
  // Which segment the workflow in state was last *fetched* for. Only the step guard
  // reads it: a redirect away from the step the user asked for is worth being sure
  // about, so it waits for fresh data. Rendering does not wait — see `permitted`.
  const [loadedFor, setLoadedFor] = useState<WizardSegment | null>(null);

  useEffect(() => {
    let live = true;
    async function fetchWorkflow() {
      try {
        const loaded = await getWorkflow(workflowId);
        if (!live) return;
        setWorkflow(loaded);
        setLoadedFor(segment);
        setSaveState("saved");
        setLoadError(null);
      } catch (cause) {
        if (!live) return;
        setLoadError(
          cause instanceof ApiError
            ? cause
            : new ApiError({ code: "UNKNOWN", message: t("wizard.load_error"), status: 0 }),
        );
      }
    }
    void fetchWorkflow();
    return () => {
      live = false;
    };
  }, [workflowId, segment, reloadToken]);

  const load = useCallback(async () => {
    setReloadToken((token) => token + 1);
  }, []);

  const applyWorkflow = useCallback((updated: Workflow) => {
    setWorkflow((current) => (current ? { ...current, ...updated } : current));
  }, []);

  // The step guard, in two parts. A segment whose prerequisite is missing (no
  // source_mode yet) redirects to the segment that supplies it; and a segment the
  // workflow has not reached redirects to where it actually stands, so a hand-typed
  // /preview cannot jump the queue. The rails already refuse to link to a locked step —
  // this is the same rule for the address bar.
  useEffect(() => {
    if (!workflow || workflow.id !== workflowId || loadedFor !== segment) return;
    const resolved = resolveWizardSegment(segment, workflow);
    if (resolved !== segment) {
      router.replace(routes.wizardStep(workflowId, resolved));
      return;
    }
    if (!isSegmentReachable(segment, workflow)) {
      router.replace(routes.wizardStep(workflowId, segmentForWorkflowStep(workflow.currentStep)));
    }
  }, [workflow, loadedFor, segment, workflowId, router]);

  if (loadError) {
    return (
      <Page>
        <ErrorState title={t("wizard.load_error")} correlationId={loadError.correlationId} onRetry={load} />
      </Page>
    );
  }

  // First load only: the workflow's own name and board are all that wait — the skeleton
  // draws the rest of the shell (header band, tabs, rail) from the URL alone. Every
  // later step change keeps the real chrome and, at most, skeletons the content.
  // A workflow fetched for another id is the same as none: the route is one component
  // for every /w/*, so a cross-workflow jump would otherwise keep rendering the old
  // screen until the fetch lands, and the click looks like it did nothing.
  if (!workflow || workflow.id !== workflowId) return <WizardShellSkeleton segment={segment} />;

  const tab = tabForSegment(segment);
  const progress: WizardProgress = workflow;
  const locked = isSegmentReadOnly(segment, workflow);
  const childProps = { workflow, refresh: load, applyWorkflow, saveState, setSaveState, locked };

  // The board mounts as soon as the workflow in hand permits the step, whether that
  // workflow came from a fetch or from the step that just advanced it — a board never
  // waits on a round trip that can only confirm what is already known. When it does not
  // permit the step, the guard above is about to redirect (or a fetch is about to say
  // it should), so the content area holds its shape with a skeleton instead.
  const boardReady =
    resolveWizardSegment(segment, workflow) === segment && isSegmentReachable(segment, workflow);

  return (
    // Desktop pins the whole frame: the topbar (AppShell), this band and the sub-step
    // rail all hold still, and the board is the only thing that scrolls. Below `lg`
    // the rail stacks above the board, so a pinned frame would leave a sliver to read
    // in — there the band sticks and the step scrolls as one column.
    <div className="flex min-h-full flex-col lg:h-full lg:min-h-[0px]">
      <div className="sticky top-[0px] z-chrome shrink-0 border-b border-border bg-card px-(--gutter-screen) pt-3 lg:static lg:min-h-(--wizard-band-height)">
        <div className="mx-auto grid max-w-content gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="m-0 font-display text-400 leading-tight font-bold tracking-tight">
              <Link href={routes.workflows()} className="text-foreground no-underline hover:underline">
                {workflow.name}
              </Link>
            </h1>
            <Badge intent="info">{workflowTypeLabel(workflow.type)}</Badge>
            {workflow.triggerWord ? <Badge className="font-mono">{workflow.triggerWord}</Badge> : null}
            <span className="ml-auto flex flex-wrap items-center gap-2">
              <SavedIndicator state={saveState} />
            </span>
          </div>
          <WizardStepper workflowId={workflowId} segment={segment} progress={progress} />
        </div>
      </div>

      {/* One frame for every step: the same page width, the same reserved rail column,
          the same content box. Start used to be a narrow centred page and the two grid
          screens took the full width, so the card under the title moved and resized as
          you walked the wizard (review round 6). */}
      <Page width="content" className="lg:flex lg:min-h-[0px] lg:flex-1 lg:flex-col lg:overflow-hidden lg:pb-[0px]">
        <RailLayout
          // `grid-rows-[minmax(0,1fr)]` is what bounds the row to the frame: an auto row
          // takes the board's full height instead, and then nothing has an overflow to
          // scroll.
          className="lg:min-h-[0px] lg:flex-1 lg:grid-rows-[minmax(0,1fr)] lg:items-stretch"
          rail={
            <WizardSubStepper
              workflowId={workflowId}
              tab={tab}
              segment={segment}
              sourceMode={workflow.sourceMode}
              progress={progress}
            />
          }
        >
          {/* The one scroll owner on desktop. The page's bottom padding rides inside it
              so the last row clears the window edge as it scrolls past. */}
          <div className="lg:h-full lg:overflow-y-auto lg:pb-6">
            <WizardLockProvider locked={locked}>
              {!boardReady ? (
                <StepContentSkeleton segment={segment} />
              ) : locked ? (
                <LockedStep>{children(childProps)}</LockedStep>
              ) : (
                children(childProps)
              )}
            </WizardLockProvider>
          </div>
        </RailLayout>
      </Page>
    </div>
  );
}

/**
 * A finished step, made read-only. One native `disabled` fieldset reaches every input,
 * select and button underneath, however deeply a board nests them; links and
 * non-form controls are untouched, so the step can still be read. `contents` keeps the
 * fieldset out of the layout.
 *
 * There is no banner: the disabled controls and the rail's ✓ already say it, and the
 * notice was one more thing to read on every finished step (review round 3).
 */
export function LockedStep({ children }: { children: ReactNode }) {
  return (
    <fieldset disabled className="contents">
      {children}
    </fieldset>
  );
}

/** The save state beside a workflow's name; the wizard band and the studio header share it. */
/** How long "Saved" stays after a save. Every change saves itself, so it is a brief confirmation. */
const SAVED_VISIBLE_MS = 2000;

export function SavedIndicator({ state }: { state: SaveState }) {
  const [savedExpired, setSavedExpired] = useState(false);
  const [previousState, setPreviousState] = useState(state);
  if (state !== previousState) {
    setPreviousState(state);
    setSavedExpired(false);
  }
  useEffect(() => {
    if (state !== "saved") return;
    const timer = setTimeout(() => setSavedExpired(true), SAVED_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [state]);

  if (state === "idle" || (state === "saved" && savedExpired)) return null;
  if (state === "error") {
    return <span className="text-caption text-destructive">{t("wizard.save_error")}</span>;
  }

  return (
    <span aria-live="polite" className="inline-flex items-center gap-1 text-caption text-muted-foreground">
      <StatusDot intent={state === "saving" ? "warn" : "ok"} />
      {state === "saving" ? t("wizard.saving") : t("wizard.saved")}
    </span>
  );
}
