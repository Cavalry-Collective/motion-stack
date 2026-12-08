import { setTimeout as sleep } from "node:timers/promises";

import { badGateway, conflict } from "../../../shared/utils/errors.js";
import { countLiveWorkers } from "../domain/runpod-port.js";

// ~20s of polling by default — long enough to catch a normal drain (apps/lora-studio/workers/README.md
// "drain (workersMax 0, ~40 s) and restore") without approaching a typical serverless
// function's execution budget. Test mode overrides both to near-zero (container.js) so
// the stub's static health response never makes a suite wait out the real window.
const DEFAULT_DRAIN_POLL_INTERVAL_MS = 2500;
const DEFAULT_DRAIN_POLL_ATTEMPTS = 8;
// A restore that fails leaves the pool unable to take any job, so it is worth a few
// tries. Three attempts a second apart keep the whole action well inside the function's
// time limit (specs/011-reliable-generation R5).
const RESTORE_ATTEMPTS = 3;
const DEFAULT_RESTORE_RETRY_DELAY_MS = 1000;

/**
 * The manual "drain, wait for empty, restore" playbook (apps/lora-studio/workers/README.md "Deployment
 * pitfalls") as one operator-triggered action: a
 * RunPod worker slot can pin to a machine RunPod has already reclaimed, and the only
 * way to force a fresh rent is to zero the endpoint's worker count and bring it back
 * up. Always targets the *primary* endpoint for the kind — never wherever a stalled
 * endpoint the job kind resolves to (../service/endpoint-ids.js `forKind`).
 *
 * One attempt per call, bounded to fit inside a single request/response — there is no
 * long-lived process to run a background retry loop on (Vercel's serverless model).
 * If one drain is not enough, the operator clicks again; `drainConfirmed: false` in
 * the result is the signal to.
 *
 * @param {{
 *   endpointIds: { forKind: (kind: string) => Promise<string> },
 *   runpodAdminPort: import('../domain/runpod-admin-port.js').RunpodAdminPort,
 *   runpodPort: { health: (endpointId: string) => Promise<unknown> },
 *   drainPollIntervalMs?: number,
 *   drainPollAttempts?: number,
 *   restoreRetryDelayMs?: number,
 * }} deps
 */
export function makeCycleEndpointWorkers({
  endpointIds,
  runpodAdminPort,
  runpodPort,
  drainPollIntervalMs = DEFAULT_DRAIN_POLL_INTERVAL_MS,
  drainPollAttempts = DEFAULT_DRAIN_POLL_ATTEMPTS,
  restoreRetryDelayMs = DEFAULT_RESTORE_RETRY_DELAY_MS,
}) {
  async function restore(endpointId, workersMax) {
    for (let attempt = 1; attempt <= RESTORE_ATTEMPTS; attempt += 1) {
      try {
        await runpodAdminPort.setWorkersMax(endpointId, workersMax);
        return;
      } catch {
        if (attempt < RESTORE_ATTEMPTS) await sleep(restoreRetryDelayMs);
      }
    }
    throw badGateway(
      "POOL_RESTORE_FAILED",
      `The workers stopped, but the worker limit could not be set back. Set it to ${workersMax} in RunPod.`,
    );
  }

  return async function cycleEndpointWorkers(kind) {
    const endpointId = await endpointIds.forKind(kind);
    const workersMax = await runpodAdminPort.getWorkersMax(endpointId);
    // Draining a pool already at 0 would "restore" it to 0: nothing to stop, and the
    // pool would stay unable to take work while the screen reported success.
    if (workersMax === 0) {
      throw conflict(
        "POOL_ALREADY_STOPPED",
        "This pool's worker limit is already 0, so there are no workers to stop.",
      );
    }
    const healthBefore = await readHealth(runpodPort, endpointId);

    await runpodAdminPort.setWorkersMax(endpointId, 0);

    let drainConfirmed = false;
    try {
      for (let attempt = 0; attempt < drainPollAttempts && !drainConfirmed; attempt += 1) {
        await sleep(drainPollIntervalMs);
        const health = await readHealth(runpodPort, endpointId);
        if (countLiveWorkers(health) === 0) drainConfirmed = true;
      }
    } finally {
      // Once zeroing succeeds, every exit path must attempt the restore. In particular,
      // an aborted request or an unexpected polling failure cannot strand the endpoint.
      await restore(endpointId, workersMax);
    }
    const healthAfter = await readHealth(runpodPort, endpointId);

    return { endpointId, workersMaxRestored: workersMax, drainConfirmed, healthBefore, healthAfter };
  };
}

/** A health probe that fails is reported as `null`, not surfaced as an error — the
 * cycle itself (drain/restore) is what must complete; health is diagnostic context. */
async function readHealth(runpodPort, endpointId) {
  return runpodPort.health(endpointId).catch(() => null);
}
