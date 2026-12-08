import { badGateway } from "../../../shared/utils/errors.js";
import { ENDPOINT_KINDS } from "../domain/runpod-port.js";

/**
 * Resolves which RunPod Serverless endpoint a kind of job runs on. The settings row wins
 * so an endpoint can be repointed from the Settings screen without a redeploy; the
 * RUNPOD_ENDPOINT_* env vars are the bootstrap fallback
 * (specs/002-wrapper-api/spec.md "Data model").
 *
 * There is deliberately no second-region failover here. It existed because the
 * `qwen-image-edit` endpoint mounted a network volume, and a volume pins an endpoint to
 * one datacenter — so when that datacenter had no capacity the endpoint had nowhere to
 * go. Dropping the volume removed the pin instead: the endpoint now rents from any of
 * RunPod's datacenters, which took it from 2 rentable GPU/datacenter combinations to 58
 * (specs/007-dataset-start-latency). A standby endpoint in one other region is a strictly
 * worse answer than not being pinned in the first place, and it cost an idle volume to
 * keep.
 *
 * @param {{
 *   env: Record<string, string | undefined>,
 *   settingsRepo: { find: () => Promise<{ endpoints: Record<string, string> } | null> },
 * }} deps
 */
export function makeEndpointIds({ env, settingsRepo }) {
  /** @param {keyof typeof ENDPOINT_KINDS} kind */
  async function forKind(kind) {
    const envKey = ENDPOINT_KINDS[kind];
    if (!envKey) throw new Error(`unknown RunPod endpoint kind: ${kind}`);

    const settings = await settingsRepo.find();
    const endpointId = settings?.endpoints?.[kind] || env[envKey];
    if (!endpointId) {
      throw badGateway(
        "RUNPOD_ENDPOINT_NOT_CONFIGURED",
        `No RunPod endpoint is configured for ${kind} (Settings, or ${envKey}).`,
      );
    }
    return endpointId;
  }

  return { forKind };
}
