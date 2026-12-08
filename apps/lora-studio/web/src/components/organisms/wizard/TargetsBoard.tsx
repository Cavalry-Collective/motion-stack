import { useEffect, useRef, useState } from "react";
import { SquarePlus } from "lucide-react";

import { Badge } from "@/components/atoms/Badge";
import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { HelpText } from "@/components/atoms/HelpText";
import { ProgressBar } from "@/components/atoms/ProgressBar";
import { Skeleton } from "@/components/atoms/Skeleton";
import {
  DataTable,
  SubRow,
  TableBody,
  TableCell,
  TableFoot,
  TableHeaderCell,
} from "@/components/molecules/DataTable";
import { useConfirm } from "@/components/molecules/ConfirmDialog";
import { EmptyState } from "@/components/molecules/EmptyState";
import { ErrorState } from "@/components/molecules/ErrorState";
import { SectionHead } from "@/components/molecules/SectionHead";
import { SkeletonGroup } from "@/components/molecules/SkeletonGroup";
import { PageHeader } from "@/components/templates/Page";
import { t } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { errorCorrelationId, errorMessage } from "@/lib/error-message";
import { Link, useRouter } from "@/lib/navigation";
import { routes } from "@/lib/routes";
import { createTarget, requeueRun, startTraining, terminateRun } from "@/services/training";
import type { Family, Run, RunStatus } from "@/services/training";
import { updateWorkflow } from "@/services/workflows";

import {
  estimateTraining,
  formatMinutes,
  hasSucceededRun,
  latestRunForTarget,
  resolveTotalSteps,
  totalEstimate,
} from "./training-model";
import { useRuns } from "./use-runs";
import { useTargets } from "./use-targets";
import { WizardNav } from "./WizardNav";
import type { WizardShellChildProps } from "./WizardShell";

const FAMILY_BADGE_LABEL: Record<Family, string> = {
  sdxl: "SDXL",
  flux: "Flux",
  krea: "Krea",
};

/**
 * The workflow trains one LoRA, on the base model of the family chosen at Start. There is
 * nothing to pick here — the family decides the checkpoint — so the target is created on
 * arrival rather than asked for, and the parameters it trains with live in
 * Settings → Training (one tab per family) rather than on this screen.
 */
export function TargetsBoard({ workflow, applyWorkflow, setSaveState, locked }: WizardShellChildProps) {
  const router = useRouter();
  const { status, targets, error, isStale, reload } = useTargets(workflow.id);
  // Polls only while something is queued or running (./use-runs.ts), so a workflow with
  // nothing in flight costs one request per visit.
  const { runs, reload: reloadRuns } = useRuns(workflow.id);
  const [addError, setAddError] = useState<unknown>(null);
  const [queueing, setQueueing] = useState(false);
  const [queueError, setQueueError] = useState<unknown>(null);
  const [advancing, setAdvancing] = useState(false);
  // One attempt per mount: a create that fails must not retry on every render, and a
  // reload that still reports zero targets must not queue a second insert.
  const creating = useRef(false);

  const backSegment = "trigger" as const;
  const imageCount = workflow.itemSummary.total;

  // Same shape as Trigger word and Instructions: land on the step and the work is already
  // done. A workflow from before the Start-step family choice has no family to derive a
  // checkpoint from, so it gets the empty state instead of a failed request.
  useEffect(() => {
    if (status !== "ready" || isStale || locked || targets.length > 0 || !workflow.family) return;
    if (creating.current) return;
    creating.current = true;

    void (async () => {
      setAddError(null);
      setSaveState("saving");
      try {
        await createTarget(workflow.id, {});
        setSaveState("saved");
        reload();
      } catch (cause) {
        setSaveState("error");
        setAddError(cause);
      }
    })();
  }, [status, isStale, locked, targets.length, workflow.family, workflow.id, reload, setSaveState]);

  // Queue stays on this screen: the table is where a run's status is reported, so there
  // is nowhere to go. Reloading the runs is what turns the row's status cell to Queued.
  async function handleQueue() {
    setQueueing(true);
    setQueueError(null);
    setSaveState("saving");
    try {
      await startTraining(workflow.id);
      setSaveState("saved");
      reloadRuns();
    } catch (cause) {
      setSaveState("error");
      setQueueError(cause);
    } finally {
      setQueueing(false);
    }
  }

  async function handleNext() {
    setAdvancing(true);
    setSaveState("saving");
    try {
      applyWorkflow(await updateWorkflow(workflow.id, { current_step: "preview" }));
      router.push(routes.wizardStep(workflow.id, "preview"));
    } catch {
      setAdvancing(false);
      setSaveState("error");
    }
  }

  const estimates = targets.map((target) =>
    estimateTraining(target.family, resolveTotalSteps(imageCount, target.params)),
  );
  const total = totalEstimate(estimates);
  const anyTargetTrained = targets.some((target) => hasSucceededRun(runs, target.id));
  const anyRunInFlight = runs.some((run) => run.status === "queued" || run.status === "running");
  const totalsCaption =
    targets.length === 1
      ? t("targets.totals_one", { count: 1, minutes: formatMinutes(total.seconds) })
      : t("targets.totals_other", {
          count: targets.length,
          minutes: formatMinutes(total.seconds),
        });

  return (
    <>
      <PageHeader
        title={t("screen.wizard_targets")}
        headingLevel="h2"
        actions={
          <>
            <WizardNav
              workflowId={workflow.id}
              segment="targets"
              sourceMode={workflow.sourceMode}
              locked={locked}
            >
              <Button asChild>
                <Link href={routes.wizardStep(workflow.id, backSegment)}>{t("wizard.back")}</Link>
              </Button>
              {/* Preview renders the trained LoRA, so there is nothing to show there
                  until at least one target has produced a file. */}
              <Button
                variant="primary"
                onClick={handleNext}
                disabled={advancing || !anyTargetTrained}
                title={anyTargetTrained ? undefined : t("targets.next_needs_trained")}
              >
                {t("wizard.next")}
              </Button>
            </WizardNav>
          </>
        }
      />

      {status === "loading" ? (
        // The card and its heading are static, so they draw now; only the target rows
        // are still due (apps/lora-studio/web/CLAUDE.md: show what the screen already has and
        // skeleton the remainder).
        <div className="grid gap-4">
          <Card className="grid gap-3">
            <SectionHead title={t("targets.card_title")} />
            <SkeletonGroup>
              <Skeleton className="h-[calc(var(--spacing-6)*3)] w-full" />
            </SkeletonGroup>
          </Card>
        </div>
      ) : status === "error" ? (
        <ErrorState
          title={errorMessage(error, "targets.load_error")}
          correlationId={errorCorrelationId(error)}
          onRetry={reload}
        />
      ) : (
        <div className="grid gap-4">
          <Card className="grid gap-3">
            <SectionHead title={t("targets.card_title")} />

            {addError ? (
              <ErrorState title={errorMessage(addError, "targets.add_error")} correlationId={errorCorrelationId(addError)} />
            ) : null}

            {targets.length === 0 ? (
              <EmptyState
                icon={SquarePlus}
                title={t("targets.empty_title")}
                description={t("targets.empty_body")}
              />
            ) : (
              <DataTable
                foot={
                  <TableFoot className="justify-between">
                    <span className="font-mono tabular-nums">{totalsCaption}</span>
                    {/* Queueing again while a run is in flight is refused by the API
                        (TRAINING_ALREADY_RUNNING); the button says so first. */}
                    <Button
                      variant="primary"
                      disabled={queueing || anyRunInFlight}
                      onClick={() => void handleQueue()}
                    >
                      {queueing
                        ? t("targets.queueing")
                        : anyRunInFlight
                          ? t("targets.queue_in_flight")
                          : t(targets.length === 1 ? "targets.queue_one" : "targets.queue_other", {
                              count: targets.length,
                            })}
                    </Button>
                  </TableFoot>
                }
              >
                <thead>
                  <tr>
                    <TableHeaderCell>{t("targets.table_model")}</TableHeaderCell>
                    <TableHeaderCell>{t("targets.table_recipe")}</TableHeaderCell>
                    <TableHeaderCell className="text-right">{t("targets.table_steps")}</TableHeaderCell>
                    <TableHeaderCell className="text-right">{t("targets.table_estimate")}</TableHeaderCell>
                    <TableHeaderCell>{t("targets.table_status")}</TableHeaderCell>
                  </tr>
                </thead>
                <TableBody>
                  {targets.map((target) => {
                    const estimate = estimateTraining(
                      target.family,
                      resolveTotalSteps(imageCount, target.params),
                    );
                    return (
                      <tr key={target.id}>
                        <TableCell>
                          <span className="flex items-center gap-2">
                            <span className="font-mono font-medium">
                              {target.checkpointDisplay ?? target.checkpointId}
                            </span>
                            <Badge>{FAMILY_BADGE_LABEL[target.family]}</Badge>
                          </span>
                          <SubRow className="font-mono">{target.outputName}</SubRow>
                        </TableCell>
                        <TableCell className="tabular-nums">
                          {t("targets.params_summary", {
                            epochs: target.params.epochs,
                            dim: target.params.network_dim,
                            lr: target.params.lr,
                            resolution: target.params.resolution,
                          })}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {resolveTotalSteps(imageCount, target.params)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {t("targets.estimate_cell", {
                            minutes: formatMinutes(estimate.seconds),
                          })}
                        </TableCell>
                        <TableCell>
                          <RunStatusCell
                            run={latestRunForTarget(runs, target.id)}
                            name={target.checkpointDisplay ?? target.checkpointId}
                            onSaveState={setSaveState}
                            onChanged={reloadRuns}
                          />
                        </TableCell>
                      </tr>
                    );
                  })}
                </TableBody>
              </DataTable>
            )}

            <HelpText>
              {t("targets.params_in_settings")}{" "}
              <Link href={routes.settings("training")}>{t("targets.params_settings_link")}</Link>
            </HelpText>

            {queueError ? (
              <ErrorState
                title={errorMessage(queueError, "targets.queue_error")}
                correlationId={errorCorrelationId(queueError)}
              />
            ) : null}
          </Card>
        </div>
      )}

    </>
  );
}

const STATUS_BADGE_INTENT: Record<RunStatus, "info" | "warn" | "bad" | "ok" | "neutral"> = {
  running: "info",
  queued: "warn",
  failed: "bad",
  succeeded: "ok",
  terminated: "neutral",
};

const STATUS_LABEL_KEY: Record<RunStatus, MessageKey> = {
  running: "runs.status_running",
  queued: "runs.status_queued",
  failed: "runs.status_failed",
  succeeded: "runs.status_succeeded",
  terminated: "runs.status_terminated",
};

/**
 * Where a target stands, in the row it belongs to. This is the whole of what the Runs
 * screen used to be: the badge, live epoch progress, the failure reason, and the two
 * actions that only make sense against a run — stop one that is going, start one again
 * that is not.
 */
function RunStatusCell({
  run,
  name,
  onSaveState,
  onChanged,
}: {
  run: Run | null;
  name: string;
  onSaveState: WizardShellChildProps["setSaveState"];
  onChanged: () => void;
}) {
  const { confirm } = useConfirm();
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);

  if (!run) return <span className="text-muted-foreground">{t("targets.status_not_started")}</span>;

  // Bound once so the async handlers below keep the non-null narrowing.
  const current = run;
  const inFlight = current.status === "queued" || current.status === "running";
  const pct = current.progress?.pct ?? (current.status === "queued" ? 0 : null);

  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    onSaveState("saving");
    try {
      await action();
      onSaveState("saved");
      onChanged();
    } catch (cause) {
      onSaveState("error");
      setActionError(cause);
    } finally {
      setBusy(false);
    }
  }

  async function handleTerminate() {
    if (!(await confirm({ title: t("runs.terminate_confirm", { name }) }))) return;
    await act(() => terminateRun(current.id));
  }

  return (
    <span className="grid gap-1">
      <span className="flex items-center gap-2">
        <Badge intent={STATUS_BADGE_INTENT[current.status]}>{t(STATUS_LABEL_KEY[current.status])}</Badge>
        {current.status === "running" && current.progress?.epoch != null && current.progress.total != null ? (
          <span className="font-mono text-caption text-muted-foreground tabular-nums">
            {t("runs.epoch_progress", {
              epoch: current.progress.epoch,
              total: current.progress.total,
              pct: pct ?? 0,
            })}
          </span>
        ) : null}
        {inFlight ? (
          <Button variant="danger" size="sm" disabled={busy} onClick={() => void handleTerminate()}>
            {t("runs.terminate")}
          </Button>
        ) : null}
        {current.status === "failed" || current.status === "terminated" ? (
          <Button size="sm" disabled={busy} onClick={() => void act(() => requeueRun(current.id))}>
            {t("runs.requeue")}
          </Button>
        ) : null}
      </span>

      {inFlight ? <ProgressBar value={pct ?? 0} label={t("runs.progress_label", { pct: pct ?? 0 })} /> : null}

      {current.status === "failed" ? (
        <span className="text-caption text-destructive">{current.error ?? t("runs.failed_generic")}</span>
      ) : null}

      {actionError ? (
        <span className="text-caption text-destructive">{errorMessage(actionError, "runs.action_error")}</span>
      ) : null}
    </span>
  );
}
