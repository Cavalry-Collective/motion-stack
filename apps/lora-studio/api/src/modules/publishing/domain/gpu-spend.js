// GPU spend estimate for the Deliver step's summary — pure arithmetic, no I/O.
//
// A run's own `metrics.wall_s` (apps/lora-studio/workers/CONTRACTS.md "`lora-train` → Output") is the only
// duration we ever observe, so spend is derived from it rather than from a RunPod billing
// API we do not call. The rates below are the list prices of the GPU classes the two
// families need — a 24 GB card for SDXL LoRA, a 48 GB card for FLUX LoRA
// (apps/lora-studio/workers/lora-train/Dockerfile "Target GPU"). They are an *estimate*, and the response
// says so.

export const GPU_HOURLY_USD = {
  sdxl: 0.76,
  flux: 1.18,
  krea: 1.18,
};

/**
 * @param {{ family: string, wallSeconds: number | null }[]} runs
 * @returns {{ usd: number | null, seconds: number, measuredRuns: number, unmeasuredRuns: number }}
 */
export function estimateGpuSpend(runs) {
  let usd = 0;
  let seconds = 0;
  let measuredRuns = 0;
  let unmeasuredRuns = 0;

  for (const run of runs) {
    if (!run.wallSeconds) {
      unmeasuredRuns += 1;
      continue;
    }
    const rate = GPU_HOURLY_USD[run.family] ?? GPU_HOURLY_USD.sdxl;
    usd += (run.wallSeconds / 3600) * rate;
    seconds += run.wallSeconds;
    measuredRuns += 1;
  }

  return {
    // Null rather than $0.00 when nothing was measurable: a zero would read as "this cost
    // nothing", which is a different claim (apps/lora-studio/api/CLAUDE.md "Unclear outcomes").
    usd: measuredRuns === 0 ? null : Math.round(usd * 100) / 100,
    seconds,
    measuredRuns,
    unmeasuredRuns,
  };
}
