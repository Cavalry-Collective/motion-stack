import { setTimeout as sleep } from "node:timers/promises";

import { RUNPOD_JOB_POLICIES } from "../domain/runpod-port.js";
import { READINESS_PROBES, classifyReadiness } from "../domain/readiness.js";

const TERMINAL = new Set(["COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT"]);
const DEFAULT_POLL_INTERVAL_MS = 500;

/** A bounded, non-destructive endpoint dispatch check. Probe input is intentionally
 * invalid for every worker and therefore must fail before model loading. This is an
 * operator diagnostic, not a preflight for every real submission. */
export function makeCheckReadiness(
  { runpodEndpoints, runpodPort },
  { now = Date.now, wait = sleep, pollIntervalMs = DEFAULT_POLL_INTERVAL_MS } = {},
) {
  return async function checkReadiness(kind) {
    const probe = READINESS_PROBES[kind];
    if (!probe) {
      return {
        state: "unsupported",
        reason: "This job type has no readiness probe.",
        checkedAt: new Date().toISOString(),
      };
    }

    const endpointId = await runpodEndpoints.forKind(kind);
    const health = await runpodPort.health(endpointId).catch(() => null);
    let submitted;
    let status;
    let output;

    try {
      submitted = await runpodPort.submit(endpointId, probe.input, null, {
        policy: RUNPOD_JOB_POLICIES.readiness,
      });
      status = submitted.status;
      const deadline = now() + probe.deadlineMs;

      while (!TERMINAL.has(status) && now() < deadline) {
        await wait(Math.min(pollIntervalMs, Math.max(0, deadline - now())));
        const body = await runpodPort.status(endpointId, submitted.id);
        status = body?.status ?? status;
        output = body?.output;
      }
    } catch {
      return {
        state: "unavailable",
        reason: "RunPod could not complete a readiness check.",
        endpointId,
        checkedAt: new Date().toISOString(),
      };
    } finally {
      if (submitted?.id && !TERMINAL.has(status)) {
        try {
          await runpodPort.cancel(endpointId, submitted.id);
        } catch {
          // The diagnostic remains non-ready; a failed best-effort cancellation must not
          // overwrite the more useful dispatch result.
        }
      }
    }

    const result = classifyReadiness({ health, status, output });
    return { ...result, endpointId, checkedAt: new Date().toISOString() };
  };
}
