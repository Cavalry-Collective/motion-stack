import { useEffect, useState } from "react";

import { Badge } from "@/components/atoms/Badge";
import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { Chip } from "@/components/atoms/Chip";
import { HelpText } from "@/components/atoms/HelpText";
import { Input } from "@/components/atoms/Input";
import { Inset } from "@/components/atoms/Inset";
import { Label } from "@/components/atoms/Label";
import { Skeleton, SkeletonLine } from "@/components/atoms/Skeleton";
import { Textarea } from "@/components/atoms/Textarea";
import { CheckRow } from "@/components/molecules/CheckRow";
import { Disclosure } from "@/components/molecules/Disclosure";
import { EmptyState } from "@/components/molecules/EmptyState";
import { ErrorState } from "@/components/molecules/ErrorState";
import { Field } from "@/components/molecules/Field";
import { Panel } from "@/components/molecules/Panel";
import { SectionHead } from "@/components/molecules/SectionHead";
import { SkeletonGroup } from "@/components/molecules/SkeletonGroup";
import { Tile, TileGrid, tileTone } from "@/components/molecules/Tile";
import { PageHeader } from "@/components/templates/Page";
import { SplitWithDrawer } from "@/components/templates/SplitWithDrawer";
import { t } from "@/i18n";
import { errorCorrelationId, errorMessage } from "@/lib/error-message";
import { Link, useRouter } from "@/lib/navigation";
import { routes, segmentForWorkflowStep } from "@/lib/routes";
import { getSettings } from "@/services/settings";
import type { Settings } from "@/services/settings";
import {
  DESTINATIONS,
  draftListing,
  publishWorkflow,
} from "@/services/publishing";
import type { Destination, DeliverableTarget, Listing, Publish } from "@/services/publishing";
import { duplicateWorkflow } from "@/services/workflows";

import { addTag, isPublishUnsupported, parsePublishUnsupported, removeTag } from "./deliver-model";
import { useDeliverables } from "./use-deliverables";
import type { ExampleImage } from "./use-deliverables";
import { WizardNav } from "./WizardNav";
import { useWizardLocked } from "./wizard-lock";
import type { WizardShellChildProps } from "./WizardShell";

const FAMILY_BADGE_LABEL: Record<string, string> = { sdxl: "SDXL", flux: "Flux" };

/**
 * design/wizard-deliver.html. Files/Samples/GPU spend are all read-only, assembled
 * server-side from rows that already exist (list-deliverables.js); the Listing draft
 * is never persisted, so it lives only in this screen's own state until Publish
 * sends it (publishing/service/draft-listing.js).
 */
export function DeliverBoard({ workflow, setSaveState, locked }: WizardShellChildProps) {
  const router = useRouter();
  const { status, deliverables, examples, error, reload } = useDeliverables(workflow.id);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [duplicating, setDuplicating] = useState(false);
  const [duplicateError, setDuplicateError] = useState<unknown>(null);
  const [listing, setListing] = useState<Listing | null>(null);
  const [nsfw, setNsfw] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getSettings()
      .then((loaded) => {
        if (!cancelled) setSettings(loaded);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleDuplicate() {
    setDuplicating(true);
    setDuplicateError(null);
    try {
      const copy = await duplicateWorkflow(workflow.id);
      router.push(routes.wizardStep(copy.id, segmentForWorkflowStep(copy.currentStep)));
    } catch (cause) {
      setDuplicateError(cause);
      setDuplicating(false);
    }
  }

  return (
    <>
      <PageHeader
        title={t("screen.wizard_deliver")}
        headingLevel="h2"
        actions={
          <>
            <WizardNav
              workflowId={workflow.id}
              segment="deliver"
              sourceMode={workflow.sourceMode}
              locked={locked}
            >
              <Button asChild>
                <Link href={routes.wizardStep(workflow.id, "preview")}>{t("wizard.back")}</Link>
              </Button>
              <Button asChild>
                <Link href={routes.workflows()}>{t("deliver.finish")}</Link>
              </Button>
            </WizardNav>
          </>
        }
      />

      {status === "loading" ? (
        // The summary panel is mostly things this screen already holds: every label is
        // static, and the reference and dataset counts come off `workflow`, which the
        // shell already fetched. Only the deliverables figures wait.
        <SplitWithDrawer
          drawer={
            <Panel title={t("deliver.summary_title")}>
              <div className="grid gap-2">
                <SummaryRow label={t("deliver.summary_reference")} value={workflow.references.length} />
                <SummaryRow label={t("deliver.summary_dataset")} value={workflow.itemSummary.total} />
                <SummaryRow label={t("deliver.summary_runs")} />
                <SummaryRow label={t("deliver.summary_trigger")} mono />
                <SummaryRow label={t("deliver.summary_targets")} />
              </div>

              <hr className="rule my-2 border-t border-border" />

              <div className="grid gap-2">
                <SectionHead title={t("deliver.published_title")} />
                {DESTINATIONS.map((destination) => (
                  <div key={destination} className="flex items-center justify-between gap-2">
                    <span className="text-caption">{destination}</span>
                    <SkeletonLine className="h-3 w-(--table-col-xs)" />
                  </div>
                ))}
              </div>
            </Panel>
          }
        >
          <SkeletonGroup>
            <Skeleton className="h-[calc(var(--spacing-6)*3)] w-full" />
          </SkeletonGroup>
        </SplitWithDrawer>
      ) : status === "error" || !deliverables ? (
        <ErrorState title={errorMessage(error, "deliver.load_error")} correlationId={errorCorrelationId(error)} onRetry={reload} />
      ) : (
        <SplitWithDrawer
          drawer={
            <Panel title={t("deliver.summary_title")}>
              <div className="grid gap-2">
                <SummaryRow label={t("deliver.summary_reference")} value={workflow.references.length} />
                <SummaryRow label={t("deliver.summary_dataset")} value={workflow.itemSummary.total} />
                <SummaryRow
                  label={t("deliver.summary_runs")}
                  value={deliverables.targets.reduce((total, target) => total + (target.runNumber ?? 0), 0)}
                />
                <SummaryRow label={t("deliver.summary_trigger")} value={deliverables.triggerWord ?? "—"} mono />
                <SummaryRow
                  label={t("deliver.summary_targets")}
                  value={deliverables.targets.map((target) => target.checkpointDisplay ?? target.checkpointId).join(" · ") || "—"}
                />
              </div>

              <hr className="rule my-2 border-t border-border" />

              <div className="grid gap-2">
                <SectionHead title={t("deliver.published_title")} />
                {DESTINATIONS.map((destination) => {
                  const latest = deliverables.publishes.find((publish) => publish.destination === destination);
                  return (
                    <div key={destination} className="flex items-center justify-between gap-2">
                      <span className="text-caption">{destination}</span>
                      {latest ? (
                        <Badge intent={latest.status === "succeeded" ? "ok" : latest.status === "failed" ? "bad" : "warn"}>
                          {t(`deliver.publish_status_${latest.status}` as "deliver.publish_status_pending")}
                        </Badge>
                      ) : (
                        <span className="text-caption text-muted-foreground">—</span>
                      )}
                    </div>
                  );
                })}
              </div>

              <hr className="rule my-2 border-t border-border" />

              <Button block disabled={duplicating} onClick={() => void handleDuplicate()}>
                {duplicating ? t("deliver.duplicating") : t("deliver.duplicate")}
              </Button>
              {duplicateError ? (
                <ErrorState title={errorMessage(duplicateError, "deliver.duplicate_error")} correlationId={errorCorrelationId(duplicateError)} />
              ) : null}
            </Panel>
          }
        >
          <div className="grid min-w-0 gap-4">
            <FilesCard targets={deliverables.targets} />
            <SamplesCard targets={deliverables.targets} />
            <ListingCard
              workflowId={workflow.id}
              examples={examples}
              listing={listing}
              onListingChange={setListing}
              nsfw={nsfw}
              onNsfwChange={setNsfw}
              setSaveState={setSaveState}
            />
            <PublishCard
              workflowId={workflow.id}
              targets={deliverables.targets}
              settings={settings}
              listing={listing}
              nsfw={nsfw}
              onPublished={reload}
              setSaveState={setSaveState}
            />
          </div>
        </SplitWithDrawer>
      )}

    </>
  );
}

/**
 * `value === undefined` means the number hasn't arrived yet: the label still draws and
 * only the value sits behind a placeholder, so the summary reads as itself while it
 * fills in rather than as a stack of grey bars.
 */
function SummaryRow({
  label,
  value,
  mono = false,
}: {
  label: string;
  value?: string | number;
  mono?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-caption text-muted-foreground">{label}</span>
      {value === undefined ? (
        <SkeletonLine className="h-3 w-(--table-col-sm)" />
      ) : (
        <span className={mono ? "font-mono text-caption" : "text-caption tabular-nums"}>{value}</span>
      )}
    </div>
  );
}

function FilesCard({ targets }: { targets: DeliverableTarget[] }) {
  const lockedStep = useWizardLocked();
  const intermediates = targets.flatMap((target) =>
    target.intermediates.map((file) => ({ target, file })),
  );

  return (
    <Card className="grid gap-3">
      <SectionHead title={t("deliver.files_title")} />
      {targets.map((target) =>
        target.final ? (
          <Inset key={target.targetId} className="flex flex-wrap items-center justify-between gap-2">
            <span className="grid min-w-0 gap-1">
              <span className="font-mono text-200 break-all">{target.final.pathname.split("/").pop()}</span>
              <span className="text-caption text-muted-foreground">
                {t("deliver.file_caption", {
                  family: FAMILY_BADGE_LABEL[target.family] ?? target.family,
                  dim: String(target.params.network_dim ?? "—"),
                  alpha: String(target.params.alpha ?? "—"),
                  epoch: String(target.final.epoch ?? "—"),
                })}
              </span>
              <span className="font-mono text-caption break-all">{target.promptSnippet}</span>
            </span>
            <Button asChild>
              <a href={target.final.url} download>
                {t("deliver.download")}
              </a>
            </Button>
          </Inset>
        ) : null,
      )}

      {intermediates.length > 0 ? (
        <Disclosure forceOpen={lockedStep} summary={t("deliver.intermediates_title")}>
          {intermediates.map(({ target, file }) => (
            <Inset key={`${target.targetId}-${file.pathname}`} className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 font-mono text-caption break-all">{file.pathname.split("/").pop()}</span>
              <span className="text-caption text-muted-foreground">{t("deliver.epoch_caption", { epoch: String(file.epoch ?? "—") })}</span>
              <Button size="sm" asChild>
                <a href={file.url} download>
                  {t("deliver.download")}
                </a>
              </Button>
            </Inset>
          ))}
        </Disclosure>
      ) : null}

      {targets.every((target) => !target.final) ? (
        <EmptyState title={t("deliver.no_files_title")} description={t("deliver.no_files_body")} />
      ) : null}
    </Card>
  );
}

function SamplesCard({ targets }: { targets: DeliverableTarget[] }) {
  const withSamples = targets.filter((target) => target.samples.length > 0);
  if (withSamples.length === 0) return null;

  return (
    <Card className="grid gap-3">
      <SectionHead title={t("deliver.samples_title")} />
      {withSamples.map((target) => (
        <div key={target.targetId} className="grid gap-2">
          <span className="text-caption text-muted-foreground">
            {FAMILY_BADGE_LABEL[target.family] ?? target.family} · {target.checkpointDisplay ?? target.checkpointId}
          </span>
          <TileGrid>
            {target.samples.map((sample, index) => (
              <Tile
                key={sample.pathname}
                imageUrl={sample.url}
                imageAlt={t("deliver.sample_alt", { index: index + 1 })}
                tone={tileTone(index)}
                meta={
                  index === target.samples.length - 1 ? (
                    <>
                      <Badge intent="ok">{t("deliver.shipped")}</Badge> {t("deliver.sample_label", { index: index + 1 })}
                    </>
                  ) : (
                    t("deliver.sample_label", { index: index + 1 })
                  )
                }
              />
            ))}
          </TileGrid>
        </div>
      ))}
    </Card>
  );
}

function ListingCard({
  workflowId,
  examples,
  listing,
  onListingChange,
  nsfw,
  onNsfwChange,
  setSaveState,
}: {
  workflowId: string;
  examples: ExampleImage[];
  listing: Listing | null;
  onListingChange: (listing: Listing) => void;
  nsfw: boolean;
  onNsfwChange: (nsfw: boolean) => void;
  setSaveState: WizardShellChildProps["setSaveState"];
}) {
  const [drafting, setDrafting] = useState(false);
  const [draftError, setDraftError] = useState<unknown>(null);
  const [tagInput, setTagInput] = useState("");
  const [coverIndex, setCoverIndex] = useState(0);

  async function handleDraft() {
    setDrafting(true);
    setDraftError(null);
    setSaveState("saving");
    try {
      const draft = await draftListing(workflowId);
      onListingChange(draft);
      setSaveState("saved");
    } catch (cause) {
      setSaveState("error");
      setDraftError(cause);
    } finally {
      setDrafting(false);
    }
  }

  return (
    <Card className="grid gap-3">
      <SectionHead
        title={t("deliver.listing_title")}
        trail={
          <Button size="sm" disabled={drafting} onClick={() => void handleDraft()}>
            {drafting ? t("deliver.listing_drafting") : listing ? t("deliver.listing_regenerate") : t("deliver.listing_generate")}
          </Button>
        }
      />

      {draftError ? (
        <ErrorState title={errorMessage(draftError, "deliver.listing_error")} correlationId={errorCorrelationId(draftError)} />
      ) : null}

      {!listing ? (
        <EmptyState title={t("deliver.listing_empty_title")} description={t("deliver.listing_empty_body")} />
      ) : (
        <>
          <Field label={t("deliver.name_label")}>
            <Input value={listing.name} onChange={(event) => onListingChange({ ...listing, name: event.target.value })} />
          </Field>
          <Field label={t("deliver.description_label")}>
            <Textarea
              rows={5}
              value={listing.description}
              onChange={(event) => onListingChange({ ...listing, description: event.target.value })}
            />
          </Field>

          <div className="grid gap-2">
            <Label>{t("deliver.tags_label")}</Label>
            <div className="flex flex-wrap gap-2">
              {listing.tags.map((tag) => (
                <Chip
                  key={tag}
                  onClick={() => onListingChange({ ...listing, tags: removeTag(listing.tags, tag) })}
                  aria-label={t("deliver.tag_remove", { tag })}
                >
                  {tag} <span aria-hidden>✕</span>
                </Chip>
              ))}
            </div>
            <Input
              value={tagInput}
              placeholder={t("deliver.tag_add_placeholder")}
              onChange={(event) => setTagInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                onListingChange({ ...listing, tags: addTag(listing.tags, tagInput) });
                setTagInput("");
              }}
            />
          </div>

          <div className="grid gap-2">
            <Label>{t("deliver.recommended_label")}</Label>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t("deliver.weight_range_label")}>
                <Input
                  size="sm"
                  value={listing.recommended.weight_range}
                  onChange={(event) =>
                    onListingChange({ ...listing, recommended: { ...listing.recommended, weight_range: event.target.value } })
                  }
                />
              </Field>
              <Field label={t("deliver.steps_label")}>
                <Input
                  size="sm"
                  type="number"
                  value={listing.recommended.steps}
                  onChange={(event) =>
                    onListingChange({ ...listing, recommended: { ...listing.recommended, steps: Number(event.target.value) } })
                  }
                />
              </Field>
              <Field label={t("deliver.cfg_label")}>
                <Input
                  size="sm"
                  type="number"
                  value={listing.recommended.cfg}
                  onChange={(event) =>
                    onListingChange({ ...listing, recommended: { ...listing.recommended, cfg: Number(event.target.value) } })
                  }
                />
              </Field>
              <Field label={t("deliver.sampler_label")}>
                <Input
                  size="sm"
                  value={listing.recommended.sampler}
                  onChange={(event) =>
                    onListingChange({ ...listing, recommended: { ...listing.recommended, sampler: event.target.value } })
                  }
                />
              </Field>
            </div>
          </div>

          {examples.length > 0 ? (
            <div className="grid gap-2">
              <Label>{t("deliver.examples_label")}</Label>
              <TileGrid size="sm">
                {examples.map((example, index) => (
                  <Tile
                    key={example.key}
                    imageUrl={example.url}
                    imageAlt={t("deliver.example_alt", { index: index + 1 })}
                    tone={tileTone(index)}
                    selected={index === coverIndex}
                    onSelect={() => setCoverIndex(index)}
                    selectLabel={t("deliver.example_select", { index: index + 1 })}
                    meta={index === coverIndex ? <Badge intent="ok">{t("deliver.cover")}</Badge> : undefined}
                  />
                ))}
              </TileGrid>
            </div>
          ) : null}

          <Field label={t("deliver.example_prompt_label")}>
            <Textarea
              rows={2}
              value={listing.example_prompts[0] ?? ""}
              onChange={(event) => {
                const nextPrompts = [...listing.example_prompts];
                nextPrompts[0] = event.target.value;
                onListingChange({ ...listing, example_prompts: nextPrompts });
              }}
            />
          </Field>

          <CheckRow
            label={t("deliver.nsfw_checkbox")}
            checked={nsfw}
            onChange={(event) => onNsfwChange(event.target.checked)}
          />
        </>
      )}
    </Card>
  );
}

function PublishCard({
  workflowId,
  targets,
  settings,
  listing,
  nsfw,
  onPublished,
  setSaveState,
}: {
  workflowId: string;
  targets: DeliverableTarget[];
  settings: Settings | null;
  listing: Listing | null;
  nsfw: boolean;
  onPublished: () => void;
  setSaveState: WizardShellChildProps["setSaveState"];
}) {
  // No default-selection effect: the checked set derives from `settings` on every
  // render until the user actually toggles one, at which point `override` takes over
  // — avoids a setState-in-effect render cascade for what is really just a computed
  // default (react-hooks/set-state-in-effect).
  const defaultSelected = new Set(DESTINATIONS.filter((destination) => settings?.tokens[destination]?.present));
  const [override, setOverride] = useState<Set<Destination> | null>(null);
  const selected = override ?? defaultSelected;
  const [publishing, setPublishing] = useState(false);
  const [results, setResults] = useState<Publish[] | null>(null);
  const [publishError, setPublishError] = useState<unknown>(null);

  const finalCount = targets.filter((target) => target.final).length;

  function toggle(destination: Destination) {
    setOverride((current) => {
      const next = new Set(current ?? defaultSelected);
      if (next.has(destination)) next.delete(destination);
      else next.add(destination);
      return next;
    });
  }

  async function handlePublish() {
    if (!listing) return;
    setPublishing(true);
    setPublishError(null);
    setSaveState("saving");
    try {
      const response = await publishWorkflow(workflowId, {
        destinations: [...selected],
        listing,
        nsfw,
      });
      setResults(response);
      setSaveState("saved");
      onPublished();
    } catch (cause) {
      setSaveState("error");
      setPublishError(cause);
    } finally {
      setPublishing(false);
    }
  }

  return (
    <Card className="grid gap-3">
      <SectionHead title={t("deliver.publish_title")} />

      <div className="grid gap-2">
        {DESTINATIONS.map((destination) => {
          const connected = Boolean(settings?.tokens[destination]?.present);
          return (
            <CheckRow
              key={destination}
              label={
                <span className="flex flex-1 items-center justify-between gap-2">
                  <strong>{destination}</strong>
                  {connected ? (
                    <Badge intent="ok">{t("deliver.connected")}</Badge>
                  ) : (
                    <span className="flex items-center gap-2">
                      <Badge intent="bad">{t("deliver.no_token")}</Badge>
                      <Link href={routes.settings()} className="text-caption">
                        {t("deliver.add_in_settings")}
                      </Link>
                    </span>
                  )}
                </span>
              }
              checked={selected.has(destination)}
              onChange={() => toggle(destination)}
            />
          );
        })}
      </div>
      <HelpText>{t("deliver.publish_help")}</HelpText>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
        <span className="text-caption text-muted-foreground">
          {t("deliver.publish_caption", { files: finalCount, destinations: selected.size })}
        </span>
        <Button
          variant="primary"
          disabled={publishing || selected.size === 0 || finalCount === 0 || !listing}
          onClick={() => void handlePublish()}
        >
          {publishing ? t("deliver.publishing") : t("deliver.publish")}
        </Button>
      </div>

      {!listing ? <HelpText>{t("deliver.publish_needs_listing")}</HelpText> : null}

      {publishError ? (
        <ErrorState title={errorMessage(publishError, "deliver.publish_error")} correlationId={errorCorrelationId(publishError)} />
      ) : null}

      {results ? (
        <div className="grid gap-3">
          {results.map((result) => (
            <PublishResultRow key={result.id} result={result} targets={targets} />
          ))}
        </div>
      ) : null}
    </Card>
  );
}

function PublishResultRow({ result, targets }: { result: Publish; targets: DeliverableTarget[] }) {
  if (result.status === "succeeded" && result.remoteUrl) {
    return (
      <Inset className="flex items-center justify-between gap-2">
        <span>
          <Badge intent="ok">{t("deliver.publish_status_succeeded")}</Badge> {result.destination}
        </span>
        <Button asChild variant="link" size="inline">
          <a href={result.remoteUrl} target="_blank" rel="noreferrer">
            {t("deliver.view_listing")}
          </a>
        </Button>
      </Inset>
    );
  }

  const unsupported = isPublishUnsupported(result) ? parsePublishUnsupported(result.error) : null;
  if (unsupported) {
    return (
      <Inset className="grid gap-2">
        <span>
          <Badge intent="warn">{t("deliver.publish_unsupported")}</Badge> {result.destination}
        </span>
        <p className="m-0 text-caption text-muted-foreground">{unsupported.message}</p>
        <div className="flex flex-wrap gap-2">
          <Button asChild size="sm">
            <a href={unsupported.manualUrl} target="_blank" rel="noreferrer">
              {t("deliver.open_destination", { destination: result.destination })}
            </a>
          </Button>
          {targets
            .filter((target) => target.final)
            .map((target) => (
              <Button key={target.targetId} size="sm" asChild>
                <a href={target.final?.url} download>
                  {t("deliver.download_named", { name: target.checkpointDisplay ?? target.checkpointId })}
                </a>
              </Button>
            ))}
        </div>
      </Inset>
    );
  }

  return (
    <Inset>
      <Badge intent="bad">{t("deliver.publish_status_failed")}</Badge> {result.destination}
      <p className="m-0 text-caption text-destructive">{result.error}</p>
    </Inset>
  );
}

