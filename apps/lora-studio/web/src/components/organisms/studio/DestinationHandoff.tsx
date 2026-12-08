import { useRef, useState } from "react";
import type { ReactNode } from "react";

import { ChevronDown, ChevronRight, ExternalLink } from "lucide-react";

import { Badge } from "@/components/atoms/Badge";
import { Button } from "@/components/atoms/Button";
import { Input } from "@/components/atoms/Input";
import { SkeletonLine } from "@/components/atoms/Skeleton";
import { StepDot } from "@/components/atoms/StepDot";
import { ActionError } from "@/components/molecules/ActionError";
import { CopyButton } from "@/components/molecules/CopyButton";
import { Field } from "@/components/molecules/Field";
import { t } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { cn } from "@/lib/cn";
import { DESTINATION_UPLOAD_URLS, readHandoffSteps, storeHandoffSteps } from "@/services/publishing";
import type { Destination, HandoffStep, Listing, Publish } from "@/services/publishing";

export const DESTINATION_SITES: Record<Destination, string> = { civitai: "civitai", tensorart: "tensor.art" };

/** What the Files card knows about the trained file: still loading, failed to load, or loaded (with or without a file). */
export type FileStatus = "loading" | "error" | "ready";

/**
 * How a pasted link fared: refused by the server with a reason the creator can fix in
 * the field, failed for another reason (shown beside Save link with a retry), or saved.
 */
export type RecordOutcome = { refusal: string } | { failure: unknown } | null;

/** How clearing the link fared: failed (shown under Clear link with a retry), or done or called off. */
export type ClearOutcome = { failure: unknown } | null;

const LISTING_FIELDS: { label: MessageKey; value: (listing: Listing) => string }[] = [
  { label: "publish.field_title", value: (listing) => listing.name },
  { label: "publish.field_description", value: (listing) => listing.description },
  { label: "publish.field_tags", value: (listing) => listing.tags.join(", ") },
  { label: "publish.field_example", value: (listing) => listing.example_prompts[0] ?? "" },
];

/**
 * One publishing site (specs/010-redesign FR-022, FR-023). Neither site takes uploads from
 * other apps (research R3), so each site is a guided hand-off: download the file, copy
 * each listing field, open the site's upload page, and paste the published model's link
 * back. None of it needs the site's API key.
 */
export function DestinationHandoff({
  workflowId,
  destination,
  publish,
  fileStatus,
  fileUrl,
  listing,
  drafting,
  open,
  onToggle,
  onDraft,
  onRecord,
  onClear,
}: {
  workflowId: string;
  destination: Destination;
  /** The site's latest recorded publish, if any. */
  publish: Publish | null;
  fileStatus: FileStatus;
  fileUrl: string | null;
  listing: Listing | null;
  drafting: boolean;
  open: boolean;
  onToggle: () => void;
  onDraft: () => void;
  onRecord: (url: string) => Promise<RecordOutcome>;
  /** `retrying` skips the confirmation the first attempt already asked for. */
  onClear: (retrying: boolean) => Promise<ClearOutcome>;
}) {
  const site = DESTINATION_SITES[destination];
  const published = publish?.status === "succeeded" && publish.remoteUrl ? publish.remoteUrl : null;
  const [link, setLink] = useState("");
  const [saving, setSaving] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ cause: unknown } | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const [clearFailure, setClearFailure] = useState<{ cause: unknown } | null>(null);
  const linkField = useRef<HTMLInputElement>(null);
  // Steps done tick off, so a creator back from the site's tab sees where they were. Only
  // a step done while the row is open settles in; ticks restored on load sit still.
  const [doneSteps, setDoneSteps] = useState<HandoffStep[]>(() => readHandoffSteps(workflowId, destination));
  const [justDone, setJustDone] = useState<HandoffStep | null>(null);

  function markDone(step: HandoffStep) {
    if (doneSteps.includes(step)) return;
    const next = [...doneSteps, step];
    setDoneSteps(next);
    setJustDone(step);
    storeHandoffSteps(workflowId, destination, next);
  }

  function refuse(message: string) {
    setRefusal(message);
    linkField.current?.focus();
  }

  async function clear(retrying: boolean) {
    setClearFailure(null);
    const outcome = await onClear(retrying);
    setClearFailure(outcome ? { cause: outcome.failure } : null);
  }

  async function save() {
    const url = link.trim();
    setFailure(null);
    if (!url) {
      refuse(t("publish.link_required", { site }));
      return;
    }
    setSaving(true);
    const outcome = await onRecord(url);
    setSaving(false);
    if (outcome && "refusal" in outcome) refuse(outcome.refusal);
    else setRefusal(null);
    setFailure(outcome && "failure" in outcome ? { cause: outcome.failure } : null);
  }

  return (
    <section aria-label={site} className="grid gap-2 border-b border-border py-3 last:border-b-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{site}</span>
        {published ? <Badge intent="ok">{t("publish.live_badge")}</Badge> : null}
        <span className="ml-auto">
          {published ? (
            <Button size="sm" onClick={() => void clear(false)}>
              {t("publish.clear_link")}
            </Button>
          ) : (
            <Button size="sm" aria-expanded={open} onClick={onToggle}>
              {t("publish.handoff")}
              {open ? (
                <ChevronDown aria-hidden className="size-(--icon-size-sm) text-muted-foreground" />
              ) : (
                <ChevronRight aria-hidden className="size-(--icon-size-sm) text-muted-foreground" />
              )}
            </Button>
          )}
        </span>
      </div>

      {published ? (
        <a href={published} target="_blank" rel="noreferrer" className="min-w-[0px] truncate text-caption">
          {published}
        </a>
      ) : null}
      {published && clearFailure ? (
        <ActionError error={clearFailure.cause} fallbackKey="publish.clear_error" onRetry={() => void clear(true)} align="end" />
      ) : null}

      {!published && open ? (
        // An ordered list, so a screen reader still announces each step's position.
        <ol className="m-0 grid gap-3 text-200">
          <HandoffStepItem position={1} done={doneSteps.includes(1)} settling={justDone === 1} label={t("publish.step_download")}>
            {fileStatus === "loading" ? (
              <SkeletonLine className="h-(--control-height-sm) w-(--table-col-sm)" />
            ) : fileStatus === "error" ? (
              <span className="text-caption text-muted-foreground">{t("publish.file_load_failed")}</span>
            ) : fileUrl ? (
              <span>
                <Button asChild size="sm">
                  <a href={fileUrl} download onClick={() => markDone(1)}>
                    {t("publish.download")}
                  </a>
                </Button>
              </span>
            ) : (
              <span className="text-caption text-muted-foreground">{t("publish.no_file")}</span>
            )}
          </HandoffStepItem>
          <HandoffStepItem position={2} done={doneSteps.includes(2)} settling={justDone === 2} label={t("publish.step_copy")}>
            {listing ? (
              <span className="flex flex-wrap gap-1">
                {LISTING_FIELDS.map(({ label, value }) => (
                  <CopyButton
                    key={label}
                    text={value(listing)}
                    label={t(label)}
                    copiedLabel={t("publish.copied")}
                    accessibleLabel={t("publish.copy_field", { field: t(label) })}
                    onError={() => setCopyFailed(true)}
                    onCopied={() => {
                      setCopyFailed(false);
                      markDone(2);
                    }}
                    disabled={!value(listing)}
                  />
                ))}
              </span>
            ) : (
              <span>
                <Button size="sm" busy={drafting} onClick={onDraft}>
                  {drafting ? t("publish.drafting") : t("publish.draft")}
                </Button>
              </span>
            )}
            {listing && copyFailed ? <ActionError error={null} fallbackKey="publish.copy_error" /> : null}
          </HandoffStepItem>
          <HandoffStepItem position={3} done={doneSteps.includes(3)} settling={justDone === 3} label={t("publish.step_open", { site })}>
            <span>
              <Button asChild size="sm">
                <a href={DESTINATION_UPLOAD_URLS[destination]} target="_blank" rel="noreferrer" onClick={() => markDone(3)}>
                  {site}
                  <ExternalLink aria-hidden className="size-(--icon-size-xs)" />
                </a>
              </Button>
            </span>
          </HandoffStepItem>
          {/* Saving the link ends the hand-off, so the last step never shows a tick. */}
          <li className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-2">
            <StepDot position={4} />
            <form
              noValidate
              className="grid gap-1"
              onSubmit={(event) => {
                event.preventDefault();
                if (!saving) void save();
              }}
            >
              <Field label={t("publish.link_label", { site })} error={refusal}>
                <Input
                  ref={linkField}
                  type="url"
                  inputMode="url"
                  value={link}
                  onChange={(event) => {
                    setLink(event.target.value);
                    setRefusal(null);
                  }}
                />
              </Field>
              <span className="flex flex-wrap items-baseline gap-2">
                <Button type="submit" size="sm" variant="primary" busy={saving}>
                  {saving ? t("publish.saving_link") : t("publish.save_link")}
                </Button>
                {failure ? <ActionError error={failure.cause} fallbackKey="publish.link_error" onRetry={() => void save()} /> : null}
              </span>
            </form>
          </li>
        </ol>
      ) : null}
    </section>
  );
}

function HandoffStepItem({
  position,
  done,
  settling,
  label,
  children,
}: {
  position: number;
  done: boolean;
  /** The step was done while the row was open, so its tick settles in. */
  settling: boolean;
  label: string;
  children: ReactNode;
}) {
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-2">
      <StepDot position={position} state={done ? "done" : "upcoming"} className={cn(done && settling && "animate-settle motion-reduce:animate-none")} />
      <div className="grid gap-1">
        <span>
          {label}
          {/* The tick says done by colour and glyph; this says it aloud. */}
          {done ? <span className="sr-only">{t("studio.stage_done_sr")}</span> : null}
        </span>
        {children}
      </div>
    </li>
  );
}
