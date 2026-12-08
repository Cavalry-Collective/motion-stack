// The publisher port (apps/lora-studio/api/CLAUDE.md "Dependency rule"). The publish use case
// depends on this shape only; which adapter answers is a composition-root decision
// (src/container.js).
//
// @typedef {Object} PublishRequest
// @property {{ name: string, description: string, tags: string[], recommended: object, example_prompts: string[], trigger_word: string | null }} listing
// @property {boolean} nsfw
// @property {{ outputName: string, family: string, checkpointDisplay: string, url: string }[]} files
//   The trained .safetensors to upload, each with a URL the destination could fetch.
// @property {{ url: string }[]} samples
//
// @typedef {Object} PublisherPort
// @property {string} destination
// @property {(request: PublishRequest) => Promise<{ remoteUrl: string, detail?: string }>} publish
//   Resolves only when the destination actually accepted the model. Anything else throws
//   — an unclear outcome is never recorded as a publish (apps/lora-studio/api/CLAUDE.md "Unclear
//   outcomes").

export const DESTINATIONS = ["civitai", "tensorart"];

/**
 * The failure both real adapters currently return. It is a *permanent, classified*
 * failure — "this destination has no write API", not "try again later"
 * (apps/lora-studio/api/CLAUDE.md "Failure handling": classify, and never retry an unsupported
 * operation). The docs link travels with it so the Deliver screen can tell the user
 * exactly where the manual upload lives.
 */
export class PublishUnsupportedError extends Error {
  /** @param {{ destination: string, message: string, docsUrl: string, manualUrl: string }} input */
  constructor({ destination, message, docsUrl, manualUrl }) {
    super(message);
    this.name = "PublishUnsupportedError";
    this.code = "PUBLISH_UNSUPPORTED";
    this.destination = destination;
    this.docsUrl = docsUrl;
    this.manualUrl = manualUrl;
  }

  /** One line, safe to store in `publishes.error` and to show a user. */
  toDetail() {
    return `${this.code}: ${this.message} Upload manually at ${this.manualUrl} (API reference: ${this.docsUrl}).`;
  }
}
