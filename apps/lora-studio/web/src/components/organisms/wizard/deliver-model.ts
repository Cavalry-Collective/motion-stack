import type { Publish } from "@/services/publishing";

/**
 * The Deliver screen's pure rules: parsing a publish result and managing the listing
 * draft's small pieces of local state (tags, examples). Nothing here is persisted —
 * the listing draft only ever lives in the component until a Publish call sends it
 * (publishing/service/draft-listing.js — "returned, never stored").
 */

/**
 * Both real publisher adapters fail every call with a one-line, already-user-facing
 * detail string (publisher-port.js `PublishUnsupportedError.toDetail()`):
 * `"PUBLISH_UNSUPPORTED: <message> Upload manually at <manualUrl> (API reference: <docsUrl>)."`
 * Parsed back apart so the Deliver screen can render the manual-upload link rather
 * than just the raw sentence (specs/003-wrapper-ui/spec.md "the PUBLISH_UNSUPPORTED
 * reality").
 */
export type PublishUnsupportedDetail = { message: string; manualUrl: string; docsUrl: string | null };

export function parsePublishUnsupported(error: string | null): PublishUnsupportedDetail | null {
  if (!error?.startsWith("PUBLISH_UNSUPPORTED:")) return null;

  const manualMatch = /Upload manually at (\S+)/.exec(error);
  const docsMatch = /API reference: (\S+)\)\.?$/.exec(error);
  if (!manualMatch) return null;

  const message = error
    .replace(/^PUBLISH_UNSUPPORTED:\s*/, "")
    .replace(/\s*Upload manually at.*$/, "")
    .trim();

  return { message, manualUrl: manualMatch[1], docsUrl: docsMatch?.[1] ?? null };
}

export function isPublishUnsupported(publish: Publish): boolean {
  return publish.status === "failed" && parsePublishUnsupported(publish.error) !== null;
}

/** Add a tag, trimmed and deduplicated case-insensitively — the same rule the
 * listing's own normalisation applies server-side (publishing/domain/listing.js). */
export function addTag(tags: string[], candidate: string): string[] {
  const trimmed = candidate.trim();
  if (!trimmed) return tags;
  if (tags.some((tag) => tag.toLowerCase() === trimmed.toLowerCase())) return tags;
  return [...tags, trimmed];
}

export function removeTag(tags: string[], tag: string): string[] {
  return tags.filter((existing) => existing !== tag);
}
