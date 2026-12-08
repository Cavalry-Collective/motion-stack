import { isTerminal } from "../domain/job.js";
import { toJobStatus } from "../../runpod/domain/runpod-port.js";
import { countLiveWorkers } from "../../runpod/domain/runpod-port.js";
import { appendQueueDiagnostic } from "../domain/queue-diagnostics.js";

/**
 * Pull terminal (and in-progress) status from RunPod for jobs whose webhooks never
 * arrived. Webhooks are the happy path; this is the safety net when APP_BASE_URL is
 * briefly unreachable, a tunnel dies, or RunPod drops a delivery
 * (apps/lora-studio/api/CLAUDE.md "Unclear outcomes" — leave open work reconcilable).
 *
 * Called from the wizard's poll endpoints so a stuck Review/Jobs light self-heals
 * without a separate cron. Review polls items and jobs in parallel, so in-flight
 * reconciles for the same workflow are coalesced.
 */
/**
 * How long a job may go without a write before the sweep will ask about it. A running
 * RunPod job posts progress and the caption loop writes a row per chunk, and a DB
 * trigger touches `updated_at` on every write — so silence is what marks a job worth
 * chasing. Skipping the lively ones keeps a 30-slot expand from putting 30 status calls
 * on RunPod every time the topbar polls.
 */
const IDLE_BEFORE_RECONCILE_MS = 2 * 60_000;

/**
 * How long a job that nothing can report on may sit untouched before it is called
 * failed. Caption and publish jobs run inside a request rather than on RunPod, so no
 * outside system knows they exist: when that process dies — a serverless timeout
 * part-way through captioning, a redeploy — the row stays `running` and the topbar
 * counts it forever. Generous on purpose: waiting too long costs a stale count, cutting
 * too early kills live work.
 */
const ORPHANED_AFTER_MS = 15 * 60_000;

/** A whole-system sweep runs at most this often, however fast the topbar polls. */
const SWEEP_INTERVAL_MS = 30_000;

const ORPHANED_ERROR =
  "The process running this job stopped before it finished, so its result was never recorded.";

function orphanedAfterMs(job) {
  if (job.payload?.submissionOutcome !== "unknown") return ORPHANED_AFTER_MS;
  const providerTtl = Number(job.payload?.policy?.ttl);
  return Number.isFinite(providerTtl) && providerTtl > 0 ? providerTtl : ORPHANED_AFTER_MS;
}

/** Only a job carrying both of these can be asked about; the rest have no one to ask. */
function isReconcilable(job) {
  return Boolean(job.runpodRequestId) && typeof job.payload?.endpointId === "string";
}

/**
 * The safety net for every open job in the system, not just one workflow's.
 *
 * The per-workflow reconcile above only heals jobs whose wizard step someone happens to
 * open, so a job on a workflow nobody revisits stays in flight for good — the topbar
 * counted a queued training job for three days and a caption job for five. This runs
 * where those jobs are actually visible: the topbar's own list.
 */
// The clock is a second argument, not a dependency: the container resolves the first one
// through a proxy that throws on any name it does not hold, so a defaulted `now` on it
// would fail at boot rather than fall back.
export function makeReconcileInFlightJobs(
  { jobsRepo, runpodPort, handleRunpodWebhook },
  { now = Date.now } = {},
) {
  /** @type {Promise<{ checked: number, applied: number }> | null} */
  let pending = null;
  let lastSweptAt = 0;

  return async function reconcileInFlightJobs() {
    if (pending) return pending;
    if (lastSweptAt && now() - lastSweptAt < SWEEP_INTERVAL_MS) return { checked: 0, applied: 0 };

    // Stamped before the work, not after: a slow sweep must not let the next poll
    // straight through behind it.
    lastSweptAt = now();
    pending = sweep({ jobsRepo, runpodPort, handleRunpodWebhook, now }).finally(() => {
      pending = null;
    });
    return pending;
  };
}

async function sweep({ jobsRepo, runpodPort, handleRunpodWebhook, now }) {
  const open = await jobsRepo.listNonTerminalAll();
  const idleSince = (job) => now() - new Date(job.updatedAt).getTime();

  const candidates = open.filter(
    (job) => isReconcilable(job) && idleSince(job) > IDLE_BEFORE_RECONCILE_MS,
  );
  const orphaned = open.filter(
    (job) => !isReconcilable(job) && idleSince(job) > orphanedAfterMs(job),
  );

  let applied = 0;
  for (const job of orphaned) {
    // transitionIfPending, not update: a late webhook or a terminate may have closed
    // this between the read and here, and a guess must never overwrite a real outcome.
    const closed = await jobsRepo.transitionIfPending(job.id, {
      status: "failed",
      error: ORPHANED_ERROR,
    });
    if (closed) applied += 1;
  }

  applied += await reconcileBatch(candidates, { jobsRepo, runpodPort, handleRunpodWebhook });
  return { checked: candidates.length + orphaned.length, applied };
}

export function makeReconcileWorkflowJobs({ jobsRepo, runpodPort, handleRunpodWebhook }) {
  /** @type {Map<string, Promise<{ checked: number, applied: number }>>} */
  const inFlight = new Map();

  return async function reconcileWorkflowJobs(workflowId) {
    const pending = inFlight.get(workflowId);
    if (pending) return pending;

    const work = doReconcile(workflowId, { jobsRepo, runpodPort, handleRunpodWebhook }).finally(
      () => {
        inFlight.delete(workflowId);
      },
    );
    inFlight.set(workflowId, work);
    return work;
  };
}

async function doReconcile(workflowId, { jobsRepo, runpodPort, handleRunpodWebhook }) {
  const open = await jobsRepo.listNonTerminalByWorkflow(workflowId);
  const candidates = open.filter(isReconcilable);
  const applied = await reconcileBatch(candidates, { jobsRepo, runpodPort, handleRunpodWebhook });
  return { checked: candidates.length, applied };
}

/** @returns {Promise<number>} how many of them were updated */
async function reconcileBatch(candidates, { jobsRepo, runpodPort, handleRunpodWebhook }) {
  let applied = 0;

  // Bounded concurrency so a 30-slot expand does not open 30 simultaneous RunPod GETs.
  const concurrency = 5;
  for (let i = 0; i < candidates.length; i += concurrency) {
    const batch = candidates.slice(i, i + concurrency);
    const results = await Promise.all(
      batch.map((job) => reconcileOne(job, { jobsRepo, runpodPort, handleRunpodWebhook })),
    );
    applied += results.filter(Boolean).length;
  }

  return applied;
}

/**
 * @returns {Promise<boolean>} true when the job (or its subject) was updated
 */
async function reconcileOne(job, { jobsRepo, runpodPort, handleRunpodWebhook }) {
  let body;
  try {
    body = await runpodPort.status(job.payload.endpointId, job.runpodRequestId);
  } catch (cause) {
    // A 404 means RunPod has expired or lost the request — that request id will
    // never resolve, so leaving the job open would queue it forever (the failure
    // mode that hit the Aug 5 train job). Anything else (unreachable, misconfigured)
    // is transient — leave the job open and let the next poll retry.
    if (cause?.code !== "RUNPOD_REQUEST_NOT_FOUND") return false;

    try {
      const result = await handleRunpodWebhook({
        jobId: job.id,
        secret: job.webhookSecret,
        body: { id: job.runpodRequestId, status: "FAILED", error: "RunPod has no record of this request." },
      });
      return Boolean(result?.applied);
    } catch {
      return false;
    }
  }

  if (!body?.status) return false;

  // A bounded redacted trace gives recovery an evidence trail. Health is diagnostic
  // context only; the later verdict requires repeated queued observations too.
  const health = typeof runpodPort.health === "function"
    ? await runpodPort.health(job.payload.endpointId).catch(() => null)
    : null;
  await jobsRepo.update(job.id, {
    payload: appendQueueDiagnostic(job.payload, {
      observedAt: new Date().toISOString(),
      runpodState: body.status,
      liveWorkers: countLiveWorkers(health),
      queued: typeof health?.jobs?.inQueue === "number" ? health.jobs.inQueue : null,
    }),
  });

  const mapped = toJobStatus(body.status);
  if (!mapped) return false;

  if (isTerminal(mapped)) {
    // Reuse the webhook path so subject rows (item / run / preview) get the same
    // transitions and output validation — including secret-gated idempotency.
    try {
      const result = await handleRunpodWebhook({
        jobId: job.id,
        secret: job.webhookSecret,
        body: {
          id: body.id ?? job.runpodRequestId,
          status: body.status,
          output: body.output,
          error: body.error,
        },
      });
      return Boolean(result?.applied);
    } catch {
      return false;
    }
  }

  // Non-terminal: mirror RunPod's word (queued ↔ running) so the UI is not stuck on
  // "queued" after the worker has already started.
  if (mapped !== job.status) {
    await jobsRepo.update(job.id, { status: mapped });
    return true;
  }

  return false;
}
