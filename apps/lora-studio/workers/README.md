# LoRA Studio GPU workers

Three RunPod Serverless workers — `qwen-image-edit`, `lora-train`, `preview-render` —
plus the shared `lorastudio_common` package they are built on. The JSON contract lives in
[CONTRACTS.md](CONTRACTS.md); this file is the runbook.

```
apps/lora-studio/workers/
├── CONTRACTS.md          the JSON contract Phase 2 builds against
├── common/               lorastudio_common: downloads, Blob uploads, progress
├── qwen-image-edit/      handler.py · Dockerfile · requirements.txt · tests/
├── lora-train/           ditto (ostris/ai-toolkit)
├── preview-render/       ditto (diffusers t2i, SDXL + FLUX + Krea)
├── scripts/local_smoke.py  run any handler locally, with or without fakes
├── pyproject.toml        ruff + pytest config
└── requirements-dev.txt  pytest, ruff, requests, PyYAML — no GPU deps
```

## Local development

No GPU, no models, no network. Heavy imports (`torch`, `diffusers`, ai-toolkit) live
inside factory functions, and each handler takes an injectable pipeline factory plus an
injectable HTTP session, so the whole handler path runs against fakes.

```bash
cd apps/lora-studio/workers
python3 -m venv .venv
.venv/bin/pip install -r requirements-dev.txt

.venv/bin/python -m pytest -q   # 211 tests, ~0.3 s
.venv/bin/ruff check .
```

Run a handler end to end against a job file, from the same folder:

```bash
# fully faked: pipeline, HTTP downloads, Blob uploads, progress
.venv/bin/python scripts/local_smoke.py \
    qwen-image-edit scripts/examples/qwen-image-edit.json --fake

# same for the other two (lora-train's fake trainer writes fake checkpoints)
.venv/bin/python scripts/local_smoke.py \
    lora-train scripts/examples/lora-train.json --fake
.venv/bin/python scripts/local_smoke.py \
    preview-render scripts/examples/preview-render.json --fake
```

Drop `--fake` to run for real (needs CUDA, the models, and reachable URLs).

Inside a built image the RunPod SDK's own local modes work as usual — both need the
`runpod` package, which is installed in the image but not in `requirements-dev.txt`:

```bash
python -u /handler.py --test_input '{"input": {…}}'   # one job, then exit
python -u /handler.py --rp_serve_api                  # FastAPI on :8000, POST /runsync
```

## Build

The build context is `apps/lora-studio/workers/`, because every image copies the shared `common/`
package alongside its handler.

```bash
cd apps/lora-studio/workers
docker build -f qwen-image-edit/Dockerfile -t <registry>/lora-studio-qwen-image-edit:1 .
docker build -f preview-render/Dockerfile  -t <registry>/lora-studio-preview-render:1  .
docker build -f lora-train/Dockerfile      -t <registry>/lora-studio-lora-train:1      .
docker push <registry>/lora-studio-qwen-image-edit:1   # …and the other two
```

Images must be **linux/amd64**; add `--platform linux/amd64` when building on Apple
silicon.

FLUX.1 Krea [dev] is **gated on Hugging Face**: the account behind the token must have
accepted its licence. Because nothing is downloaded at build time, the token is no longer
a build secret — set `HF_TOKEN` as a **runtime env var on the endpoint template**, where
it is read when the weights are first fetched onto the network volume.

Builds take no model-related arguments. Every image is code-only; see *Model weights at
runtime* below.

### Model weights at runtime

**Model weights are never baked into a worker image.** Images carry code only (~10–15 GB).
Weights are fetched at runtime into `HF_HOME=/root/.cache/huggingface` — the container
disk — so every freshly rented worker downloads its own copy.
`test_no_dockerfile_bakes_model_weights` fails the suite if a bake step reappears in any
of the three Dockerfiles.

This is a standing rule, not a tuning knob. Baking put tens of GB into Docker layers,
did not fit the CI runner, and rotted silently — the qwen bake still named 2509 through
the whole 2511 cutover, so it would have shipped weights no alias could ask for.

| Image | Weights fetched at runtime | Image size |
|---|---|---|
| `qwen-image-edit` | `Qwen/Qwen-Image-Edit-2511` (~70 GB) | ~10 GB |
| `preview-render` | one per family: `stabilityai/stable-diffusion-xl-base-1.0`, `black-forest-labs/FLUX.1-dev`, `black-forest-labs/FLUX.1-Krea-dev` (~7 GB, ~34 GB, ~34 GB) | ~10 GB |
| `lora-train` | same three, plus ai-toolkit in the image | ~15 GB |

A job fetches only the checkpoint it names, so the totals above are the whole catalogue,
not one job's download.

Both FLUX repos are gated, so the endpoint needs `HF_TOKEN` set as a runtime env var on the
template (it used to be a build secret).

**No endpoint keeps a network volume, and none is pinned to a datacenter.** A volume costs
about $0.07/GB/month whether or not anything runs, and it **pins an endpoint to one
datacenter**, so the endpoint can only rent cards that have serverless capacity there.

The cost of running without a cache is a cold download per freshly rented worker, measured
at roughly 290 MB/s with `HF_HUB_ENABLE_HF_TRANSFER=1` — about 120 s for preview render's
~34 GB FLUX set, against 242.6 s for `qwen-image-edit`'s ~70 GB.

## Create the endpoints

One RunPod Serverless endpoint per image (Console → Serverless → New Endpoint, or the
`runpod` CLI). Settings that matter:

| Setting | qwen-image-edit | lora-train | preview-render |
|---|---|---|---|
| GPU | 48 GB (A6000/L40S) | 48 GB for FLUX, 24 GB ok for SDXL | 48 GB (24 GB if SDXL only) |
| Active workers | 0 | 0 | 0 |
| Max workers | 5 (dataset fan-out) | 2 | 2 |
| Idle timeout | 60 s | 60 s | 60 s |
| Execution timeout | 40 min | 3 h | 30 min |
| Container disk | 120 GB | 120 GB | 120 GB |
| Network volume | none | none | none |
| FlashBoot | on | on | on |

Container disk holds the image *and* the weights, since there is no volume: ~10-15 GB of
image plus up to ~75 GB of weights. Use 120 GB on all three templates.

Endpoint environment variables: everything a job needs — URLs, upload tokens, progress
secrets — arrives in the job input, so no job secret is baked into an image or attached to
an endpoint. Three are set on the template instead:

- **`HF_TOKEN`** on `preview-render` and `lora-train`: weights are fetched at runtime and
  `FLUX.1-dev` / `FLUX.1-Krea-dev` are gated, so without it the first fetch fails 401/403.
- **`HF_HOME=/root/.cache/huggingface`** — the container disk, on all three.
- **`HF_HUB_ENABLE_HF_TRANSFER=1`** on all three, which is what makes a cold download
  ~290 MB/s.
- **`SENTRY_DSN`**, optional, on all three: turns on error monitoring
  (`lorastudio_common.monitoring`). Unset, the worker sends nothing. See `apps/lora-studio/RUNNING.md`
  § 8.

### GPU sizing

**For `qwen-image-edit` the alias decides the card, not the other way round.** Each
quantisation scheme has a CUDA compute-capability floor and a residency, and together
those pick the rentable pool. `plan_load` reads the card's real capacity per job and
refuses one it cannot serve, so a mis-sized pin fails fast instead of running 3x slow.

| Alias | Resident | Needs cc | Needs usable | Smallest card |
|---|---|---|---|---|
| `-fp8` | 20.7 GiB | 8.9 | 31.7 GiB | 48 GB, Ada or Blackwell |
| `-int8` | 20.7 GiB | 8.0 | 31.7 GiB | 48 GB, adds all Ampere |
| `-nf4` | 10.5 GiB | 6.0 | 21.5 GiB | 24 GB, effectively any card |
| bf16 | spills | 8.0 | — | any; slow by design |
| `flux-kontext-dev-int8` | 12.2 GiB | 8.0 | 21.5 GiB | 24 GB |
| `flux-kontext-dev-nf4` | 6.2 GiB | 6.0 | 17.5 GiB | 24 GB |
| `flux-krea-dev-nf4` | 6.2 GiB | 6.0 | 17.5 GiB | 24 GB (cannot edit) |

| Worker | 24 GB | 48 GB |
|---|---|---|
| `qwen-image-edit` | nf4 only | fp8 / int8 / nf4 |
| `lora-train` (SDXL) | Fine at 1024 px, batch 1 | Faster; allows batch 2-4 |
| `lora-train` (FLUX / Krea) | Only quantised, very slow | Recommended |
| `preview-render` (SDXL) | Fine | Not needed |
| `preview-render` (FLUX / Krea) | Does not fit — refused up front | Required |

**For `preview-render` the family and the load path decide the floor.** The worker holds
its weights in full precision, so there is no alias to trade against. Each family is sized
against its own requirement:

| Family and load path | Resident | + reserve | Needs usable | Smallest card |
|---|---|---|---|---|
| SDXL | 6.52 GiB | 11.0 | **17.52 GiB** | 24 GB |
| FLUX / Krea, repo load (T5 parked on the host) | 22.54 GiB | 11.0 | **33.54 GiB** | 48 GB |
| FLUX / Krea, single-file load (T5 cannot be parked) | 31.39 GiB | 11.0 | **42.39 GiB** | 48 GB |

Krea is `FLUX.1-Krea-dev` — same architecture and the same weight set, so it needs no
figure of its own.

The endpoint's GPU list is pinned at the 33.54 GiB floor, which is the largest family in
*ordinary* use. It is deliberately **not** raised to the 42.39 GiB single-file figure: a
FLUX checkpoint supplied by `base_checkpoint.url` is one blob that cannot be taken apart,
and it is refused on a card that cannot hold it rather than every other workload losing the
card. Every FLUX entry in the checkpoint catalogue uses the repo path.

**These are GiB, and the source figures are not.** `FAMILY_WEIGHTS_GB` comes from Hugging
Face blob byte sizes divided by 10⁹ — decimal GB — while a card's usable memory is reported
in GiB. Budgeting one against the other overstates residency by 7.4%, which matters at the
margin: an SDXL floor of 7.0 + 11.0 = 18.0 admits an RTX A4500 (18.5 GiB usable) on
arithmetic that mixes units, where the honest figure is 17.52 GiB. `preview-render`
converts before it budgets. **`qwen-image-edit` still mixes the two units** — flagged
deliberately and not corrected in this change, so its table above reads high.

**A 48 GB card is not 48 GiB.** The A40/L40S report ~44.4 GiB usable, and denoising
1024² needs ~11 GiB of that free *on top of* the weights: one ~5 GiB activation
allocation, plus roughly as much again held by the caching allocator in slices too small
to reuse. Both image workers size their loads against that number rather than against
the weights alone (`plan_load` in each handler), park their text encoders on the host to
pay for it, and set `PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True` to claw back the
fragmented half. Two live OOMs — one host, one CUDA — are behind that.

**Neither image worker assumes 44.4 GiB any more.** Both read the card they landed on with
`torch.cuda.mem_get_info()` per job and plan against that, and both refuse a card below the
requirement before a single weight is fetched — as `invalid_input`, a *successful* job
carrying an error, because a retry would rent a second card to fail identically. 44.4 GiB
survives only as the off-GPU fallback that lets the tests run on a laptop.

The 11 GiB figure is an *inferred* upper bound, not a measurement — roughly half of it is
allocator fragmentation that `expandable_segments` should already recover.
`qwen-image-edit` reports `peak_allocated_gb` / `peak_reserved_gb` / `fragmentation_gb` on
its closing `infer` post, so the
budget can be brought down on evidence rather than guessed again.
Lowering it would not widen the preview pool: cutting the reserve from 11 GiB to 4 GiB
moves it by 9 slots and does not change the cheapest well-supplied card, because the card
population clusters at 24 GB and 48 GB with nothing in between.

**Availability is per datacenter.** No endpoint is pinned to one, but a
card's availability still differs per datacenter, so query what is actually rentable before
choosing a GPU list — `serverless` availability is a different pool from the
`gpuAvailability` figure the GraphQL API reports for Pods:

```
GET https://api.runpod.io/v2/catalog/gpus?include=AVAILABILITY&product=SERVERLESS&cloud=SECURE
```

### Cost estimate

Published GPU rates (runpod.io/pricing, fetched 2026-07-26): 24 GB RTX 4090 $1.10/hr,
24 GB L4/A5000 $0.69/hr, 48 GB A6000/A40 $1.22/hr, 48 GB L40S $1.75/hr. Serverless bills
per second of execution, so idle costs nothing with 0 active workers. Rough per-unit
estimates — **unmeasured**, to be replaced with real numbers in Phase 4:

| Unit | Assumption | Estimate on 48 GB A6000 |
|---|---|---|
| One dataset item (Qwen edit, 28 steps) | ~25 s + amortised cold start | ~$0.01 |
| A 30-image dataset | 30 items, some cold starts | ~$0.30-0.50 |
| One SDXL LoRA (30 images, 10 epochs) | ~45 min | ~$0.90 |
| One FLUX LoRA (30 images, 10 epochs) | ~2 h | ~$2.50 |
| One preview batch (12 renders) | ~3 min | ~$0.06 |

Cold starts dominate short jobs: the first job on a worker pays the model load
(30-90 s from a baked image). Keep max workers low enough that the queue reuses warm
workers instead of cold-starting new ones.

## Job submission, webhooks, retries

The backend submits async jobs and never polls RunPod from the browser:

```
POST https://api.runpod.ai/v2/<endpoint-id>/run
Authorization: Bearer <RUNPOD_API_KEY>
{
  "input": { … },
  "webhook": "https://lora-studio.example/api/webhooks/runpod",
  "policy": {"executionTimeout": 2400000, "ttl": 10800000}
}
```

The backend sends the documented endpoint timeout again as a per-job policy so console
configuration drift cannot silently shorten a run. Initial dataset expansion is one
serial batch and uses a 90-minute execution timeout; single-image edits keep the
40-minute Qwen budget that covers a cold model download.

- The response's `id` is stored on the `jobs` row; the webhook carries the same `id`
  plus `status` and `output`.
- RunPod retries a webhook that does not answer 2xx (a handful of attempts with backoff),
  so the webhook route must be **idempotent** — treat a repeat as a no-op.
- A **failed job is retried by RunPod** on the same input. That is why every failure this
  code can classify comes back as a *successful* job whose `output` holds
  `{"error": {code, message}}` (see CONTRACTS.md): an `invalid_input` must not be retried,
  and a retried GPU job costs real money. Only genuine infrastructure failures raise.
- Cancel with `POST /v2/<endpoint-id>/cancel/<job-id>` (the Runs sub-step's "terminate").

## What was verified against upstream documentation

Checked while writing this; the code cites the same sources at the point of
use. Nothing here was verified by *running* it against RunPod, Vercel, or a GPU.

| Area | Source | What it fixed |
|---|---|---|
| Handler API | [docs.runpod.io/serverless/workers/handler-functions](https://docs.runpod.io/serverless/workers/handler-functions) | `handler(job)` with `job["id"]`/`job["input"]`, `runpod.serverless.start({"handler": handler})`, error returned as a dict, 10/20 MB payload caps |
| Local testing | [docs.runpod.io/serverless/development/local-testing](https://docs.runpod.io/serverless/development/local-testing) | `--test_input`, `test_input.json`, `--rp_serve_api` (FastAPI on :8000, `/runsync`) |
| Dockerfile shape | [docs.runpod.io/serverless/workers/create-dockerfile](https://docs.runpod.io/serverless/workers/create-dockerfile) | `CMD ["python", "-u", "/handler.py"]`; RunPod prefers cached models over baked ones — noted in the network-volume section |
| Base image tag | [hub.docker.com/r/runpod/pytorch](https://hub.docker.com/r/runpod/pytorch) tag list | `runpod/pytorch:1.1.0-cu1281-torch291-ubuntu2404` (current at authoring; torch ships in the base, so it is not re-pinned) |
| Blob client upload | [vercel.com/docs/vercel-blob/client-upload](https://vercel.com/docs/vercel-blob/client-upload) + `@vercel/blob@2.6.1` source | The wire protocol: `PUT https://vercel.com/api/blob/?pathname=…`, `authorization: Bearer`, `x-api-version: 12`, `x-vercel-blob-store-id`, `x-content-type`, `x-vercel-blob-access`; multipart `POST /mpu` with `x-mpu-action` create/upload/complete, 8 MB parts; tokens are pathname-scoped, which is why `token_url` exists |
| ai-toolkit config | `config/examples/train_lora_flux_24gb.yaml` and `toolkit/config_modules.py` in [ostris/ai-toolkit](https://github.com/ostris/ai-toolkit) | Exact key names (`network.linear`, `train.lr_scheduler`, `datasets[].num_repeats`, `save.save_every`, `model.arch`), and that save_root is `training_folder/<name>` with `<name>_000000250.safetensors` files |
| Qwen edit pipeline | [huggingface.co/docs/diffusers/api/pipelines/qwenimage](https://huggingface.co/docs/diffusers/main/en/api/pipelines/qwenimage) | `QwenImageEditPlusPipeline.from_pretrained("Qwen/Qwen-Image-Edit-2511")`, `true_cfg_scale`, `.images[0]` |
| Model ids | Hugging Face API | `Qwen/Qwen-Image-Edit-2511` (public; no diffusers-format fp8 exists — fp8 is applied at load), `stabilityai/stable-diffusion-xl-base-1.0` (public), `black-forest-labs/FLUX.1-Krea-dev` (**gated**) |

## Images

Images: `ghcr.io/<owner>/motion-stack-lora-studio-*`, built and pushed by
`.github/workflows/worker-images.yml`. **Take an image tag from the build record**
(`gh run list --workflow=worker-images.yml`), never from `git rev-parse HEAD`: the workflow
only triggers on `apps/lora-studio/workers/**`, so a later docs commit has no image and a template pointing
at one leaves workers looping `unhealthy` with no worker logs exposed by the API.

RunPod lowers an idle endpoint's worker limit on its own: to 2 after 3 days with no requests,
and to 0 after 7. At 0 RunPod refuses every job. The app restores the limit set in
Settings → Workers before it submits, and the daily `worker-limits` workflow reports any pool
below it.

### Changing an endpoint

Follow every step.

1. **Check the queue is empty.** `GET https://api.runpod.ai/v2/<id>/health` must show
   `inQueue: 0` and `inProgress: 0`. A change bumps the endpoint version and orphans
   queued jobs, which complete as `invalid_output` with no progress posts.
2. **Apply it.** `PATCH https://api.runpod.io/v2/serverless/<id>`. The worker limit is
   `{"workers": {"max": n}}`. The old `rest.runpod.io` host no longer resolves.
3. **Read it back and diff it.** A `PATCH` has returned HTTP 200 after validating 28 GPU
   classes and storing 20, dropping exactly the two that had capacity. A success response
   is not evidence. RunPod accepts MIG variants and some Server Editions and does not store
   them.
4. **Recycle the workers.** `PATCH workersMax: 0`, wait ~40 s, `PATCH workersMax: <n>`.
   Existing workers keep their original card and their original template until recycled, so
   a job can still land on a card the new list excludes.
5. **Confirm with a timed submission.** Published availability describes a pool that is not
   the one serverless rents from, so a catalogue figure alone never confirms a change.

### Deployment pitfalls

- **buildx attestations break RunPod pulls.** The default provenance manifest puts an
  `unknown/unknown` entry in the OCI index and workers exit instantly without logs.
  `provenance: false, sbom: false` in build-push-action.
- **`workersMax: 1` can queue forever.** A worker slot pins to one physical machine;
  if its GPU is taken you never boot and the scaler has nowhere else to go. Use ≥2.
