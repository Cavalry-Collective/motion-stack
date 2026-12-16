import { useEffect, useState } from "react";
import type { CSSProperties, ReactNode } from "react";

import { Badge } from "@/components/atoms/Badge";
import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { Input } from "@/components/atoms/Input";
import { Skeleton, SkeletonLine } from "@/components/atoms/Skeleton";
import { Textarea } from "@/components/atoms/Textarea";
import { ActionError } from "@/components/molecules/ActionError";
import { useConfirm } from "@/components/molecules/ConfirmDialog";
import { CopyButton } from "@/components/molecules/CopyButton";
import { EmptyState } from "@/components/molecules/EmptyState";
import { ErrorState } from "@/components/molecules/ErrorState";
import { Field } from "@/components/molecules/Field";
import { SectionHead } from "@/components/molecules/SectionHead";
import { SkeletonGroup, SkeletonTiles } from "@/components/molecules/SkeletonGroup";
import { Tile, TileGrid, tileTone } from "@/components/molecules/Tile";
import { PageHeader } from "@/components/templates/Page";
import { StackMark, STACK_PIECE_COUNT } from "@/components/organisms/chrome/StackMark";
import { t } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { errorCorrelationId, errorMessage } from "@/lib/error-message";
import { useRouter } from "@/lib/navigation";
import { routes } from "@/lib/routes";
import { runViewTransition } from "@/lib/view-transition";
import { ApiError } from "@/services/api-error";
import { DESTINATIONS, clearPublish, draftListing, readStoredListing, recordPublish, storeListing } from "@/services/publishing";
import type { DeliverableTarget, Destination, Listing, Publish } from "@/services/publishing";
import { duplicateWorkflow } from "@/services/workflows";
import type { WorkflowDetail } from "@/services/workflows";
import { cn } from "@/lib/cn";
import { useConnections } from "@/lib/use-connections";

import { useDeliverables } from "../wizard/use-deliverables";
import { useUrlState } from "../wizard/use-url-state";
import type { SaveState } from "../wizard/WizardShell";
import { DESTINATION_SITES, DestinationHandoff } from "./DestinationHandoff";
import type { ClearOutcome, RecordOutcome } from "./DestinationHandoff";
import { ListingImages } from "./ListingImages";
import { STICKY_STAGE_HEADER } from "./StageMainAction";

type StageError = { cause: unknown; fallback: MessageKey };
/** Where a failed action's message sits: under the header's Duplicate, or beside the Draft listing pressed. */
type ActionFailure = StageError & { retry: () => void; at: "header" | "listing" | "handoff" };

/** The reason codes the server gives for a refused link, worded on screen in the creator's language. */
const REFUSAL_KEYS: Record<string, MessageKey> = {
  not_a_link: "publish.link_not_a_link",
  not_web: "publish.link_not_web",
  wrong_site: "publish.link_wrong_site",
};

/** What to say for a link the server refused: its reason code, or a plain failure for one this screen does not know. */
export function refusalMessage(cause: ApiError, site: string): string {
  const code = cause.details.find((detail) => detail.field === "remote_url")?.message;
  const key = code ? REFUSAL_KEYS[code] : undefined;
  return t(key ?? "publish.link_error", { site });
}

/** `?destination=none`: the user closed the hand-off, which must win over opening one by default. */
const CLOSED_DESTINATION = "none";

/** The version a duplicate will most likely take; the server picks the next free one. */
export function nextVersionLabel(name: string): string {
  const match = /\sv(\d+)$/i.exec(name.trim());
  return `v${match ? Number(match[1]) + 1 : 2}`;
}

/**
 * The Publish stage: the
 * trained file, the same Test section as Train, an editable listing, and a guided
 * hand-off per site. Once a site has the model's link, the LoRA is live and the next
 * step is a v2.
 */
export function PublishStage({
  workflow,
  setSaveState,
  refresh,
}: {
  workflow: WorkflowDetail;
  setSaveState: (state: SaveState) => void;
  /** Re-reads the LoRA, so the stage rail marks Publish done the moment a link lands. */
  refresh?: () => Promise<void>;
}) {
  const connections = useConnections();
  const router = useRouter();
  const { confirm } = useConfirm();
  const { status, deliverables, examples, batches, error: loadError, reload } = useDeliverables(workflow.id);
  const [destinationParam, setDestinationParam] = useUrlState("destination");
  const [listing, setListing] = useState<Listing | null>(() => readStoredListing(workflow.id));
  const [busy, setBusy] = useState<"drafting" | "duplicating" | null>(null);
  const [actionError, setActionError] = useState<ActionFailure | null>(null);
  const [liveCopyFailed, setLiveCopyFailed] = useState(false);

  const target: DeliverableTarget | null = deliverables?.targets.find((each) => each.final) ?? deliverables?.targets[0] ?? null;
  const latestFor = (destination: Destination): Publish | null =>
    deliverables?.publishes.find((publish) => publish.destination === destination) ?? null;
  const live = DESTINATIONS.map((destination) => ({ destination, publish: latestFor(destination) })).find(
    ({ publish }) => publish?.status === "succeeded" && publish.remoteUrl,
  );
  // A link that lands while the screen is open swaps the page inside a view transition, so
  // the cards below glide down instead of jumping, and the live card plays its arrival. A
  // LoRA opened already live draws at once and stays still.
  const liveKey = live?.publish?.remoteUrl ? `${live.destination} ${live.publish.remoteUrl}` : null;
  const [drawnLiveKey, setDrawnLiveKey] = useState<string | null | undefined>(undefined);
  const [landedWhileOpen, setLandedWhileOpen] = useState(false);
  if (status === "ready" && drawnLiveKey === undefined) setDrawnLiveKey(liveKey);
  const liveChanging = drawnLiveKey !== undefined && drawnLiveKey !== liveKey;
  useEffect(() => {
    if (!liveChanging) return;
    runViewTransition(() => {
      setLandedWhileOpen(liveKey !== null);
      setDrawnLiveKey(liveKey);
    });
  }, [liveChanging, liveKey]);
  const shownLive = live && liveKey === drawnLiveKey ? live : null;

  /**
   * Drafting and duplicating are actions, not saves of the LoRA, so they leave the
   * header's save state alone; a failure shows next to the button that was pressed.
   */
  async function act(nextBusy: "drafting" | "duplicating", failure: Omit<ActionFailure, "cause">, action: () => Promise<void>) {
    setBusy(nextBusy);
    setActionError(null);
    try {
      await action();
    } catch (cause) {
      setActionError({ cause, ...failure });
    } finally {
      setBusy(null);
    }
  }

  const draft = (at: "listing" | "handoff") =>
    act("drafting", { fallback: "publish.draft_error", retry: () => void draft(at), at }, async () =>
      changeListing(await draftListing(workflow.id)),
    );

  function changeListing(next: Listing) {
    setListing(next);
    storeListing(workflow.id, next);
  }

  const duplicate = () =>
    act("duplicating", { fallback: "publish.duplicate_error", retry: () => void duplicate(), at: "header" }, async () => {
      const copy = await duplicateWorkflow(workflow.id);
      router.push(routes.studioStage(copy.id, "subject"));
    });

  async function record(destination: Destination, url: string): Promise<RecordOutcome> {
    setSaveState("saving");
    try {
      await recordPublish(workflow.id, destination, url, listing ?? undefined);
      // The server now holds the listing with the publish, so the browser copy can go.
      storeListing(workflow.id, null);
      setSaveState("saved");
      reload();
      void refresh?.();
      return null;
    } catch (cause) {
      // The field or the message under Save link explains the failure, so the header stays quiet.
      setSaveState("idle");
      // A link from another site is the creator's to fix in the field; anything else is ours.
      if (cause instanceof ApiError && cause.status === 400) return { refusal: refusalMessage(cause, DESTINATION_SITES[destination]) };
      return { failure: cause };
    }
  }

  /** A retry skips the question: the creator already said yes to this clear. */
  async function clear(destination: Destination, retrying: boolean): Promise<ClearOutcome> {
    const site = DESTINATION_SITES[destination];
    const confirmed =
      retrying ||
      (await confirm({
        title: t("publish.clear_confirm", { site }),
        body: t("publish.clear_body", { site }),
        confirmLabel: t("publish.clear_link"),
      }));
    if (!confirmed) return null;
    setSaveState("saving");
    try {
      await clearPublish(workflow.id, destination);
      setSaveState("saved");
      reload();
      void refresh?.();
      return null;
    } catch (cause) {
      // The message sits under Clear link, so the header stays quiet.
      setSaveState("idle");
      return { failure: cause };
    }
  }

  const openDestination =
    destinationParam === CLOSED_DESTINATION
      ? null
      : (destinationParam ?? DESTINATIONS.find((destination) => !latestFor(destination)?.remoteUrl) ?? null);

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <PageHeader
        title={t("publish.title")}
        className={cn("mb-0", STICKY_STAGE_HEADER)}
        actions={
          shownLive ? (
            <div className="grid justify-items-end gap-1">
              <Button variant="primary" busy={busy === "duplicating"} onClick={() => void duplicate()}>
                {busy === "duplicating" ? t("publish.duplicating") : t("publish.duplicate", { version: nextVersionLabel(workflow.name) })}
              </Button>
              {actionError?.at === "header" ? (
                <ActionError error={actionError.cause} fallbackKey={actionError.fallback} onRetry={actionError.retry} align="end" className="max-w-(--measure)" />
              ) : null}
            </div>
          ) : null
        }
      />

      {shownLive?.publish?.remoteUrl ? (
        <Card
          data-arrived={landedWhileOpen ? "" : undefined}
          className="grid gap-3 data-arrived:animate-rise motion-reduce:animate-none md:grid-cols-[auto_minmax(0,1fr)_auto] md:items-center"
        >
          {/* The last stage sets the mark's red block: the stack is built. */}
          <LiveMark landing={landedWhileOpen} />
          <div className="grid gap-2">
            <span>
              <Badge intent="ok">{t("publish.live_badge")}</Badge>
            </span>
            <h2 className="m-0 font-display text-400 leading-tight font-bold tracking-tight">
              {t("publish.live_title", { name: workflow.name, site: DESTINATION_SITES[shownLive.destination] })}
            </h2>
            <span className="truncate text-caption text-muted-foreground">{shownLive.publish.remoteUrl}</span>
            <span className="flex flex-wrap gap-2">
              <CopyButton
                text={shownLive.publish.remoteUrl}
                label={t("publish.copy_link")}
                copiedLabel={t("publish.copied")}
                onError={() => setLiveCopyFailed(true)}
                onCopied={() => setLiveCopyFailed(false)}
              />
              <Button asChild size="sm">
                <a href={shownLive.publish.remoteUrl} target="_blank" rel="noreferrer">
                  {t("publish.open_listing")}
                </a>
              </Button>
            </span>
            {liveCopyFailed ? <ActionError error={null} fallbackKey="publish.copy_error" /> : null}
          </div>
          {examples.length > 0 ? (
            <TileGrid size="xs" className="md:w-[calc(var(--spacing-6)*6)]">
              {examples.slice(0, 4).map((example, index) => (
                <span
                  key={example.key}
                  data-arrived={landedWhileOpen ? "" : undefined}
                  className="grid data-arrived:animate-rise motion-reduce:animate-none"
                  // The tiles follow the card and its mark in, one after another.
                  style={landedWhileOpen ? ({ animationDelay: `calc(${index + 2} * var(--stagger-step))` } as CSSProperties) : undefined}
                >
                  <Tile imageUrl={example.url} imageAlt={example.prompt} tone={tileTone(index)} fit="contain" />
                </span>
              ))}
            </TileGrid>
          ) : null}
        </Card>
      ) : null}

      {/* Below lg the two columns dissolve into one ordered list, so the hand-off comes
          right after the file instead of below the test renders; lg keeps two columns. */}
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(0,1fr)_var(--drawer-width)]">
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 max-lg:contents">
          <Card data-publish-card className="grid gap-3 [--publish-card-name:publish-files] max-lg:order-1">
            <SectionHead as="h2" title={t("publish.files")} />
            {status === "loading" ? (
              <SkeletonGroup>
                <Skeleton className="h-(--control-height) w-full" />
              </SkeletonGroup>
            ) : status === "error" ? (
              <ErrorState title={errorMessage(loadError, "publish.load_error")} correlationId={errorCorrelationId(loadError)} onRetry={reload} />
            ) : target?.final ? (
              <div className="flex flex-wrap items-center gap-3">
                <span className="grid min-w-0 flex-1 gap-1">
                  <span className="font-medium break-all">{target.final.pathname.split("/").pop()}</span>
                  <span className="text-caption text-muted-foreground">
                    {t(target.final.final === false && target.final.epoch ? "publish.file_meta_epoch" : "publish.file_meta", {
                      version: String(target.runNumber),
                      epoch: String(target.final.epoch ?? ""),
                      checkpoint: target.checkpointDisplay ?? target.checkpointId,
                      dim: String(target.params.network_dim ?? "—"),
                      epochs: String(target.params.epochs ?? "—"),
                    })}
                  </span>
                  <span className="font-mono text-caption break-all">{target.promptSnippet}</span>
                </span>
                <Button asChild size="sm">
                  <a href={target.final.url} download>
                    {t("publish.download")}
                  </a>
                </Button>
              </div>
            ) : (
              <p className="m-0 text-200 text-muted-foreground">{t("publish.no_file")}</p>
            )}
          </Card>

          <Card data-publish-card className="grid gap-3 [--publish-card-name:publish-images] max-lg:order-3">
            <SectionHead as="h2" title={t("publish.images")} />
            {status === "ready" ? (
              <ListingImages
                workflowId={workflow.id}
                batches={target ? batches.filter((batch) => batch.targetId === target.targetId) : batches}
                runId={target?.runId ?? null}
                shippedCheckpoint={target?.final ? { epoch: target.final.epoch ?? null, earlier: target.final.final === false } : null}
                onChanged={reload}
              />
            ) : (
              <SkeletonTiles count={4} />
            )}
          </Card>

          <Card data-publish-card className="grid gap-3 [--publish-card-name:publish-listing] max-lg:order-4">
            <SectionHead
              as="h2"
              title={t("publish.listing")}
              trail={
                listing ? (
                  <Button size="sm" busy={busy === "drafting"} disabled={!connections.planner} onClick={() => void draft("listing")}>
                    {busy === "drafting" ? t("publish.drafting") : t("publish.redraft")}
                  </Button>
                ) : null
              }
            />
            {actionError?.at === "listing" ? (
              <ActionError error={actionError.cause} fallbackKey={actionError.fallback} onRetry={actionError.retry} />
            ) : null}
            {listing ? (
              <ListingFields listing={listing} onChange={changeListing} />
            ) : (
              <EmptyState
                title={t("publish.no_listing")}
                action={
                  <Button busy={busy === "drafting"} disabled={!connections.planner} onClick={() => void draft("listing")}>
                    {busy === "drafting" ? t("publish.drafting") : t("publish.draft")}
                  </Button>
                }
              />
            )}
          </Card>
        </div>

        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 max-lg:contents">
          <Card data-publish-card className="grid gap-1 [--publish-card-name:publish-destinations] max-lg:order-2">
            <SectionHead as="h2" title={t("publish.destinations")} />
            {DESTINATIONS.map((destination) => (
                <DestinationHandoff
                  key={destination}
                  workflowId={workflow.id}
                  destination={destination}
                  publish={latestFor(destination)}
                  fileStatus={status}
                  fileUrl={target?.final?.url ?? null}
                  listing={listing}
                  drafting={busy === "drafting"}
                  open={openDestination === destination}
                  onToggle={() => setDestinationParam(openDestination === destination ? CLOSED_DESTINATION : destination)}
                  onDraft={() => void draft("handoff")}
                  onRecord={(url) => record(destination, url)}
                  onClear={(retrying) => clear(destination, retrying)}
                />
              ))}
            {actionError?.at === "handoff" ? (
              <ActionError error={actionError.cause} fallbackKey={actionError.fallback} onRetry={actionError.retry} />
            ) : null}
          </Card>

          <Card data-publish-card className="grid gap-2 [--publish-card-name:publish-summary] max-lg:order-5">
            <SectionHead as="h2" title={t("publish.summary")} />
            {/* An uploaded dataset has no references by design; the Dataset row gives its image count. */}
            {workflow.sourceMode !== "upload_dataset" ? (
              <SummaryRow label={t("publish.summary_references")} value={String(workflow.references.length)} />
            ) : null}
            <SummaryRow label={t("publish.summary_dataset")} value={t("publish.summary_dataset_value", { count: workflow.itemSummary.total })} />
            <SummaryRow
              label={t("publish.summary_checkpoint")}
              value={status === "loading" ? <SkeletonLine className="w-(--table-col-sm)" /> : target ? (target.checkpointDisplay ?? target.checkpointId) : "—"}
            />
            <SummaryRow label={t("publish.summary_trigger")} value={workflow.triggerWord ?? "—"} mono />
          </Card>
        </div>
      </div>
    </div>
  );
}

function ListingFields({ listing, onChange }: { listing: Listing; onChange: (listing: Listing) => void }) {
  // Tags are typed as one comma-separated line, so the text keeps its trailing comma
  // while the listing keeps the clean list.
  const [tagsText, setTagsText] = useState(listing.tags.join(", "));
  const [tagsFrom, setTagsFrom] = useState(listing.tags);
  if (listing.tags !== tagsFrom) {
    setTagsFrom(listing.tags);
    if (listing.tags.join(", ") !== tagsText.split(",").map((tag) => tag.trim()).filter(Boolean).join(", ")) {
      setTagsText(listing.tags.join(", "));
    }
  }
  return (
    <div className="grid gap-3">
      <Field label={t("publish.field_title")}>
        <Input value={listing.name} onChange={(event) => onChange({ ...listing, name: event.target.value })} />
      </Field>
      <Field label={t("publish.field_description")}>
        <Textarea rows={5} value={listing.description} onChange={(event) => onChange({ ...listing, description: event.target.value })} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("publish.field_tags")}>
          <Input
            value={tagsText}
            onChange={(event) => {
              setTagsText(event.target.value);
              onChange({ ...listing, tags: event.target.value.split(",").map((tag) => tag.trim()).filter(Boolean) });
            }}
          />
        </Field>
        <Field label={t("publish.field_example")}>
          <Input
            className="font-mono"
            value={listing.example_prompts[0] ?? ""}
            onChange={(event) => onChange({ ...listing, example_prompts: [event.target.value, ...listing.example_prompts.slice(1)] })}
          />
        </Field>
      </div>
    </div>
  );
}

function SummaryRow({ label, value, mono = false }: { label: string; value: ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-2 text-200">
      <span className="text-muted-foreground">{label}</span>
      <span className={mono ? "font-mono" : "tabular-nums"}>{value}</span>
    </div>
  );
}

/**
 * The live card's mark. Saved on this visit, it starts with the three bars set and the
 * red block drops in; opened already live, it is drawn whole and still.
 */
function LiveMark({ landing }: { landing: boolean }) {
  const [set, setSet] = useState(landing ? STACK_PIECE_COUNT - 1 : STACK_PIECE_COUNT);
  useEffect(() => {
    if (set === STACK_PIECE_COUNT) return;
    // A frame later, so the bars are on screen before the block drops onto them.
    const frame = requestAnimationFrame(() => setSet(STACK_PIECE_COUNT));
    return () => cancelAnimationFrame(frame);
  }, [set]);
  return <StackMark set={set} className="size-[calc(var(--spacing-6)-var(--spacing-1))] text-foreground" />;
}
