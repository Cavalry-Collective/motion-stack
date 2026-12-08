import { useEffect, useRef, useState } from "react";
import { SquarePlus } from "lucide-react";

import { Badge } from "@/components/atoms/Badge";
import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { useConfirm } from "@/components/molecules/ConfirmDialog";
import { ProgressBar } from "@/components/atoms/ProgressBar";
import { EmptyState } from "@/components/molecules/EmptyState";
import { ErrorState } from "@/components/molecules/ErrorState";
import { SkeletonTiles } from "@/components/molecules/SkeletonGroup";
import { Tile, TileGrid, tileTone } from "@/components/molecules/Tile";
import { PageHeader } from "@/components/templates/Page";
import { SplitWithDrawer } from "@/components/templates/SplitWithDrawer";
import { t } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { errorCorrelationId, errorMessage } from "@/lib/error-message";
import { Link, useRouter } from "@/lib/navigation";
import { routes } from "@/lib/routes";
import { runCaptions, updateItem } from "@/services/dataset";
import type { CaptionScope, CaptionStyle, DatasetItem } from "@/services/dataset";
import { updateWorkflow } from "@/services/workflows";

import { CaptionItemDrawer } from "./CaptionItemDrawer";
import { countItems, hasCaption, jobPercent, runningCaptionJob } from "./dataset-model";
import { useDatasetItems } from "./use-dataset-items";
import { useUrlState } from "./use-url-state";
import { WizardNav } from "./WizardNav";
import type { WizardShellChildProps } from "./WizardShell";

/**
 * The screen no longer offers a style picker — natural-language captions are what a
 * LoRA dataset trains on, and the API still needs the field. The other styles remain
 * in the service contract (dataset.ts `CAPTION_STYLES`) for whoever calls it next.
 */
const CAPTION_STYLE: CaptionStyle = "natural_language";

/**
 * design/wizard-captions.html — Gemini captions for the whole dataset. The job runs
 * inside the request (run-captions-job.js), so the button stays busy for its whole
 * life while the grid polls the job's own progress and fills in as tiles land.
 */
export function CaptionsBoard({ workflow, applyWorkflow, setSaveState, locked }: WizardShellChildProps) {
  const router = useRouter();
  const { confirm } = useConfirm();
  // Both source modes end on this screen, so "back" is whichever sub-step precedes it on
  // this workflow's own rail (wizard-model.ts `subStepsFor`).
  // Expand path: Caption follows image review (step 4 of Generate dataset).
  const previousSegment = workflow.sourceMode === "dataset_expand" ? "review" : "upload";
  const [captioning, setCaptioning] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [errorFallbackKey, setErrorFallbackKey] = useState<MessageKey>("captions.run_error");
  const [advancing, setAdvancing] = useState(false);
  const [selectedId, setSelectedId] = useUrlState("item");
  const captionsStarted = useRef(false);

  const { status, items, jobs, error: loadError, isStale, reload } = useDatasetItems(workflow.id, {
    pollWhile: captioning,
  });

  const counts = countItems(items);
  const captionJob = runningCaptionJob(jobs);
  const selectedIndex = items.findIndex((item) => item.id === selectedId);
  const selected = selectedIndex === -1 ? null : items[selectedIndex];

  /**
   * `overwriteEdited` is not a control any more — a caption the user wrote is theirs,
   * and only the two paths that mean "redo this exact image" set it (review round 5).
   */
  async function caption(options: { scope: CaptionScope; overwriteEdited?: boolean }) {
    setCaptioning(true);
    setSaveState("saving");
    setError(null);
    setErrorFallbackKey("captions.run_error");
    try {
      await runCaptions(workflow.id, {
        style: CAPTION_STYLE,
        scope: options.scope,
        overwrite_edited: options.overwriteEdited ?? false,
      });
      setSaveState("saved");
    } catch (cause) {
      setSaveState("error");
      setError(cause);
    } finally {
      setCaptioning(false);
      reload();
    }
  }

  /**
   * The API captions a dataset, never a single image, so "regenerate this one" clears
   * its caption and runs the job over whatever is then missing — which, unless another
   * image is also uncaptioned, is exactly this one. Overwrite is on for that run: a
   * caption the user cleared by hand is a hand-edit, and the job would otherwise skip
   * the very image they asked to redo (run-captions-job.js `selectCandidates`).
   */
  /**
   * Redo the whole dataset. Clears every caption first, so the grid empties and each
   * tile pulses while its replacement is written — the wait is visible, rather than the
   * old text sitting there looking like nothing is happening. Overwrite is on for the
   * same reason `regenerateOne` sets it: a caption cleared by hand counts as hand-edited,
   * and the job would otherwise skip exactly the images the user asked to redo.
   *
   * Destructive — it discards captions the user wrote — so it asks first
   * (apps/lora-studio/web/CLAUDE.md "Destructive actions").
   */
  async function regenerateAll() {
    if (
      !(await confirm({ title: t("captions.regenerate_all_confirm", { count: counts.total }) }))
    ) {
      return;
    }

    setCaptioning(true);
    try {
      await Promise.all(items.map((item) => updateItem(item.id, { caption: "" })));
      reload();
    } catch (cause) {
      setCaptioning(false);
      setSaveState("error");
      setError(cause);
      return;
    }
    await caption({ scope: "missing", overwriteEdited: true });
  }

  async function regenerateOne(item: DatasetItem) {
    await updateItem(item.id, { caption: "" });
    await caption({ scope: "missing", overwriteEdited: true });
  }

  // Landing on Caption with uncaptioned images starts the job, the way landing on
  // Instructions generates them (PlanBoard) — the user came here for captions, and a
  // screen that waits to be told is a step they can forget to take. Only what is
  // missing: anything already captioned stays as it is until they ask for a redo.
  useEffect(() => {
    if (locked || captionsStarted.current) return;
    if (status !== "ready" || isStale) return;
    if (counts.missingCaption === 0) return;

    captionsStarted.current = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void caption({ scope: "missing" });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one-shot when Caption lands with work to do
  }, [locked, status, isStale, counts.missingCaption, workflow.id]);

  async function handleNext() {
    setAdvancing(true);
    setSaveState("saving");
    try {
      applyWorkflow(await updateWorkflow(workflow.id, { current_step: "trigger" }));
      router.push(routes.wizardStep(workflow.id, "trigger"));
    } catch {
      setAdvancing(false);
      setSaveState("error");
    }
  }

  return (
    <>
      <PageHeader
        title={t("screen.wizard_captions")}
        headingLevel="h2"
        actions={
          <>
            <WizardNav
              workflowId={workflow.id}
              segment="captions"
              sourceMode={workflow.sourceMode}
              locked={locked}
            >
              <Button asChild>
                <Link href={routes.wizardStep(workflow.id, previousSegment)}>{t("wizard.back")}</Link>
              </Button>
              <Button variant="primary" onClick={handleNext} disabled={advancing || captioning}>
                {t("wizard.next")}
              </Button>
            </WizardNav>
          </>
        }
      />

      <SplitWithDrawer
        drawer={
          selected ? (
            <CaptionItemDrawer
              // Remounts when the server row changes, so the drawer's draft fields
              // reseed from the saved values after a regenerate, revert or caption run.
              key={`${selected.id}-${selected.updatedAt}`}
              item={selected}
              position={selectedIndex + 1}
              onClose={() => setSelectedId(null)}
              onChanged={reload}
              onRegenerate={regenerateOne}
            />
          ) : null
        }
      >
        <div className="grid gap-4">
          {captionJob ? (
            <ProgressBar
              value={jobPercent(captionJob) ?? 0}
              label={t("captions.job_progress", {
                done: captionJob.progress?.completed ?? 0,
                total: captionJob.progress?.total ?? 0,
              })}
            />
          ) : null}

          {status === "error" ? (
            <ErrorState
              title={errorMessage(loadError, "captions.load_error")}
              correlationId={errorCorrelationId(loadError)}
              onRetry={reload}
            />
          ) : status === "ready" && items.length === 0 ? (
            <EmptyState
              icon={SquarePlus}
              title={t("captions.empty_title")}
              description={t("captions.empty_body")}
              action={
                <Button asChild variant="primary">
                  <Link href={routes.wizardStep(workflow.id, previousSegment)}>
                    {t("captions.empty_action")}
                  </Link>
                </Button>
              }
            />
          ) : (
            // On a card, like References and Generate dataset — a step's content area
            // is a raised surface throughout the wizard (review round 8). Shown
            // immediately even while loading — the button and card are already known
            // content, only the tile area itself is a placeholder
            // (apps/lora-studio/web/CLAUDE.md "skeleton only what is genuinely still due").
            <Card asChild>
              <section className="grid gap-3">
                {/* No filter and no captioned/missing tally: each tile already says
                    whether it has a caption, so both were a second telling of what the
                    grid shows (review round 11). */}
                <div className="flex justify-end">
                  {/* Secondary, the same as the plan screen's Regenerate instructions.
                      Captioning runs itself on arrival, so this is only ever the redo
                      after a regenerated dataset — hand-written captions survive it, and
                      the drawer's per-image Regenerate is how you replace one of those. */}
                  <Button
                    disabled={captioning || counts.total === 0}
                    onClick={() => void regenerateAll()}
                  >
                    {captioning ? t("captions.captioning") : t("captions.regenerate_all")}
                  </Button>
                </div>

                {status === "loading" ? (
                  <SkeletonTiles count={8} />
                ) : (
                  <TileGrid>
                    {items.map((item, index) => (
                      <CaptionTile
                        key={item.id}
                        item={item}
                        index={index}
                        // Anything without a caption while a run is in flight is waiting for
                        // one — an indeterminate pulse on the tile, since there is no
                        // per-image progress to report.
                        captioning={(captioning || Boolean(captionJob)) && !hasCaption(item)}
                        selected={item.id === selectedId}
                        onSelect={() => setSelectedId(item.id)}
                      />
                    ))}
                  </TileGrid>
                )}
              </section>
            </Card>
          )}

          {error ? (
            <ErrorState
              title={errorMessage(error, errorFallbackKey)}
              correlationId={errorCorrelationId(error)}
            />
          ) : null}
        </div>
      </SplitWithDrawer>

    </>
  );
}

function CaptionTile({
  item,
  index,
  captioning,
  selected,
  onSelect,
}: {
  item: DatasetItem;
  index: number;
  captioning: boolean;
  selected: boolean;
  onSelect: () => void;
}) {
  const label = item.label ?? item.slotId ?? t("captions.image_position", { position: index + 1 });

  return (
    <Tile
      // The grid favours the small derivative for a fast load; CaptionItemDrawer still
      // shows the full-resolution `item.url` when a tile is opened.
      imageUrl={item.thumbnailUrl ?? item.url}
      imageAlt={label}
      placeholder={String(index + 1).padStart(2, "0")}
      tone={tileTone(index)}
      // Square frames keep the grid even; the render inside keeps its own proportions,
      // since a cropped image can't be judged against its caption.
      fit="contain"
      busy={captioning}
      selected={selected}
      onSelect={onSelect}
      selectLabel={t("captions.open_item", { label })}
      meta={
        captioning ? (
          <Badge intent="info">{t("captions.status_captioning")}</Badge>
        ) : hasCaption(item) ? (
          <span className="block min-w-0 break-words">{item.caption}</span>
        ) : (
          <Badge intent="warn">{t("captions.status_missing")}</Badge>
        )
      }
    />
  );
}
