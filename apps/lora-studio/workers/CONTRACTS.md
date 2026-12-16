# Worker contracts

The authoritative JSON contract for the three RunPod Serverless endpoints. Phase 2
(`002-wrapper-api`) is written against **this file**, not against handler code. Anything
here that changes is a breaking change for the backend.

Every job is submitted to RunPod with `input`, a webhook, and a workload-specific
`policy` that bounds execution time and total queue lifetime. RunPod adds `id`. Outputs
are the value RunPod returns under `output` (async jobs deliver it to the webhook).

- [Shared conventions](#shared-conventions)
- [`qwen-image-edit`](#qwen-image-edit)
- [`lora-train`](#lora-train)
- [`preview-render`](#preview-render)
- [Errors](#errors)

---

## Shared conventions

### Files in — always an HTTPS URL

Workers never hold Blob credentials. Every image, zip, LoRA, or checkpoint arrives as an
HTTPS URL that the worker downloads with retries (3 attempts, exponential backoff, 4xx is
not retried) under a per-field size cap:

| Field | Cap |
|---|---|
| `source_image_url` | 64 MB |
| `dataset_zip_url` | 4 GB |
| `lora_url` | 2 GB |
| `base_checkpoint.url` | 32 GB |

### Files out — `upload`

Every job carries an `upload` object. Workers PUT their outputs through the **Vercel Blob
client-upload protocol** and return **pathnames only** — bytes never travel through the
RunPod response (`/run` caps payloads at 10 MB, `/runsync` at 20 MB, and webhook bodies
have to stay small).

```jsonc
"upload": {
  "kind": "vercel-blob-client-token",   // the only kind
  "prefix": "workflows/<id>/items/<slot>",  // pathnames are "<prefix>/<name>"
  "access": "public",                   // or "private"; default "public"

  // Either a token minted for exactly one pathname …
  "token": "vercel_blob_client_<storeId>_<payload>",

  // … or the backend's handleUpload route, which the worker calls once per file.
  "token_url": "https://lora-studio.example/api/blob/upload",
  "token_headers": { "x-job-secret": "…" },

  // Optional. Which host speaks the client-upload protocol; default below.
  "api_url": "https://vercel.com/api/blob"
}
```

**A Vercel client token authorises one exact pathname** — it is minted from the pathname
the browser (here: the worker) asks for, and the store validates it. So:

- `qwen-image-edit` writes one file and can use a pre-minted `token` (the backend then
  also fixes `output_name`).
- `lora-train` and `preview-render` write a number of files that is only known while the
  job runs, so they need `token_url`. The worker POSTs the same body the `@vercel/blob`
  browser client posts and expects the same reply:

```jsonc
// POST <token_url>
{"type": "blob.generate-client-token",
 "payload": {"pathname": "workflows/w1/runs/r1/mei.safetensors",
             "clientPayload": null, "multipart": true}}
// 200 →
{"clientToken": "vercel_blob_client_…"}
```

The route must therefore mint tokens with `addRandomSuffix: false`, a `validUntil` long
enough to cover the run (training can exceed the 1 hour default), and a
`maximumSizeInBytes` above 300 MB. Files over 100 MB are uploaded multipart in 8 MB
parts; tokens for them must be minted with `multipart: true`.

**`api_url` — where the protocol is spoken.** Defaults to `https://vercel.com/api/blob`.
A backend with no Blob store (local-dir storage mode — no `BLOB_READ_WRITE_TOKEN`) cannot
mint a Vercel token at all, so it **serves this same protocol itself** at
`<APP_BASE_URL>/internal/v1/blob` and sends that as `api_url` alongside a pre-minted
`token` it signed. The worker's protocol logic is identical either way; only the base URL
and who signed the token differ. That token is scoped to the job and to its whole
`prefix` rather than to one exact pathname, so `token_url`/`token_headers` are absent in
that mode and every file in the job reuses the one token.

### Progress — optional, best effort

If `progress_url` is present the worker POSTs updates to it; `progress_secret` is sent as
`X-Job-Secret`. A failed POST is ignored — progress never fails a job.

```jsonc
{"job_id": "…", "phase": "train", "step": 1800, "total": 6000,
 "metrics": {"epoch": 3, "total_epochs": 10, "loss": 0.081, "step": 1800, "eta_s": 840}}
```

`lora-train` counts optimiser steps in `step`/`total` and posts at every whole percent, at each new epoch, and at least every 20 s while steps arrive. `eta_s` is the time left, measured from the first optimiser step so the model load does not inflate it. It is `null` until two steps have been seen.

Phases: `download`, `load`, `infer` / `render` / `train`, `upload`.

`load` is followed by a `load:<step>` per component. A worker the OOM killer takes during
model load raises nothing and never reaches the `error` post, so its last phase is the
only evidence of where it died: `qwen-image-edit` posts `load:transformer`,
`load:text_encoder`, `load:vae`, `load:pipeline`; `preview-render` posts `load:pipeline`,
`load:lora`, preceded by `load:text_encoder_2` on FLUX and Krea only. Treat `phase` as a
free-form string — the steps vary by family and may be added to.

**A phase may be posted more than once.** `qwen-image-edit` posts `infer` twice: once at
`step 0` to open the phase, and again when denoising returns, carrying the memory reading.
Consumers key on the latest post for a phase rather than assuming one each.

Every `load:` post from `qwen-image-edit` carries the plan it chose *and the card it
landed on*, so a run can be read back without guessing which GPU served it:

```jsonc
{"vram_gb": 20.7, "headroom_gb": 23.7, "fits_inference": true, "spills_to_cpu": false,
 "device_vram_gb": 44.39, "device_name": "NVIDIA L40S", "compute_capability": 8.9,
 "quantisation": "fp8"}
```

The closing `infer` post carries what denoising actually cost. `fragmentation_gb` is
`reserved - allocated` — the allocator holding memory in slices too small to reuse, which
is roughly half of the ~11 GiB activation budget and the half
`PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True` is meant to recover:

```jsonc
{"peak_allocated_gb": 5.1, "peak_reserved_gb": 11.0, "fragmentation_gb": 5.9}
```

### Determinism

`seed` is optional everywhere. When it is absent the worker draws one, and **every
output echoes the effective seed and the full effective params** (defaults resolved), so
a run can be reproduced exactly by resubmitting the echoed values.

### Supported families

`lora-train` and `preview-render` both take a `family` field, and both accept the same
three values. (`qwen-image-edit` has no families — it picks a model by alias instead.)

| `family` | Repo | Architecture |
|---|---|---|
| `sdxl` | `stabilityai/stable-diffusion-xl-base-1.0` | UNet, ddpm |
| `flux` | `black-forest-labs/FLUX.1-dev` | flow-matching DiT |
| `krea` | `black-forest-labs/FLUX.1-Krea-dev` | flow-matching DiT — the same one |

**`krea` is handled identically to `flux`.** It is `FLUX.1-Krea-dev`: same architecture,
same weight set, same samplers, defaults, architecture flags, noise scheduler and memory
requirement. Nothing sizes, configures or loads it separately, and it needs no change to
either endpoint's GPU list. It is a separate `family` value only because the checkpoint
catalogue offers it as one.

**`CHECKPOINT_FAMILIES` is the single source of which families exist.**
`apps/lora-studio/api/src/modules/training/domain/checkpoints.js` declares it. Each instance keeps
its checkpoints in its own database, and every checkpoint names one of these families.
Each worker's `FAMILIES` tuple must equal that list. A family the backend offers and a
worker rejects is refused at input validation before any GPU is rented — which is what
happened to `krea` — and a family a worker accepts but the backend never offers is
unreachable. A drift guard test fails when the two disagree.

`h3` is **not** supported: no worker serves it, and the trainer it needs is not the one
`lora-train` runs. The catalogue has no entry for it, leaving `sdxl`, `flux` and
`krea` as the offered and the supported list.

A job naming any other family is refused as `invalid_input` with the supported families
named. Deploy a worker image that supports a family before the backend offers it.

---

## `qwen-image-edit`

One instruction edit per job — used both for dataset-item generation and for the Dataset
Review refine/regenerate path (same contract, different `source_image_url`).

### Input

| Field | Type | Default | Notes |
|---|---|---|---|
| `source_image_url` | string (https) | — | required |
| `reference_image_urls` | string[] | `[]` | up to 2 extra images, appended after the source as identity references |
| `instruction` | string | — | required; the edit instruction, not a diffusion prompt |
| `negative` | string | `""` | |
| `width`, `height` | int | `1024` | 256–2048, multiple of 16. Equal values are a **pixel budget**: the worker re-shapes them to the source aspect at the same area (a 2:3 source against `1024` generates 832×1248). Unequal values are authoritative and used as given. |
| `cfg` | number | `4.0` | 1–20, passed as `true_cfg_scale` |
| `steps` | int | `28` | 1–100. The model card samples at 40; measured at a fixed seed and size, 40 vs 28 moved a mean of 0.87/255 per pixel for 31% more wall clock, so 28 is the default. |
| `seed` | int | drawn | 0 ≤ seed < 2^53 |
| `model` | enum | `qwen-image-edit-2511-fp8` | `-int8`, `-int8-lightning-8step`, `-int8-lightning-4step`, `-nf4`, `qwen-image-edit-2511` (bf16), the FLUX aliases below, and legacy `qwen-image-edit-2509(-fp8)` which resolve to 2511 |
| `output_name` | string | `<job id>.png` | file name under `upload.prefix` |
| `upload` | object | — | required |
| `progress_url`, `progress_secret` | string | — | optional |

### Output

```jsonc
{"pathname": "workflows/w1/items/slot-03/job-1.png",
 "seed": 7, "width": 1024, "height": 1024,
 "weights_source": "runpod-cache",
 "timings": {"load_s": 41.2, "infer_s": 12.9},
 "params": { /* the full effective input, minus upload/progress */ }}
```

`weights_source` says where the worker read the base model: `runpod-cache` (the endpoint's
cached model) or `hub` (downloaded into `HF_HOME`). A warm job repeats its cold load's value.

### Which `model` to ask for

Official aliases load `Qwen/Qwen-Image-Edit-2511` — same weight class as 2509 (~57.7 GB
bf16: transformer ~40.9, text encoder ~16.6, VAE ~0.25). Components are loaded and placed
one at a time, so host RAM peaks well under the container's budget either way, and the
16.6 GB text encoder is parked in host RAM under every official alias: it encodes one
short prompt per job, so it is the cheapest thing to take off a card that needs ~11 GiB
free to denoise. What differs is the transformer.

**The alias picks the quantisation, and the quantisation picks the GPU pool.** Each scheme
has a CUDA compute-capability floor, and that floor is what decides which cards the
endpoint can rent — the reason a job waits is usually this table, not the queue.

| Alias | Resident | Needs capability | Smallest card | Pool |
|---|---|---|---|---|
| `qwen-image-edit-2511-fp8` (default) | 20.7 GiB | 8.9 | 48 GB | Ada and Blackwell only |
| `qwen-image-edit-2511-int8` | 20.7 GiB | 8.0 | 48 GB | adds A40, A6000, A100 |
| `qwen-image-edit-2511-int8-lightning-8step` / `-4step` | 21.5 GiB | 8.0 | 48 GB | as int8 |
| `qwen-image-edit-2511-nf4` | 10.5 GiB | 6.0 | 24 GB | effectively every card |
| `qwen-image-edit-2511` (bf16) | spills | 8.0 | — | runs anywhere, slowly |
| `flux-kontext-dev-int8` | 12.2 GiB | 8.0 | 24 GB | FLUX instruction edit |
| `flux-kontext-dev-nf4` | 6.2 GiB | 6.0 | 16 GB | FLUX instruction edit |
| `flux-krea-dev-nf4` | 6.2 GiB | 6.0 | 16 GB | text-to-image; cannot edit |

- **`qwen-image-edit-2511-fp8`** — quantised to fp8 as it loads, leaving ~23.7 GiB free on
  a 44.4 GiB card. torchao asserts compute capability 8.9, which excludes every Ampere
  card, so this is the narrowest pool of the four.
- **`qwen-image-edit-2511-int8`** — int8 weight-only, dequantised to bf16 for the matmul.
  Identical residency to fp8 with an 8.0 floor, so the whole Ampere generation qualifies.
- **`qwen-image-edit-2511-int8-lightning-8step` / `-4step`** — int8 plus lightx2v's
  step-distilled LoRA (bf16, 850 MB, fetched at runtime) and the scheduler it was distilled
  with. Send `steps` 8 or 4 to match, `cfg` 1 and an empty `negative`: the distilled model
  runs without classifier-free guidance. A worker holds one pipeline, so switching alias
  reloads.
- **Cached model.** When the endpoint's Model field names `Qwen/Qwen-Image-Edit-2511`, RunPod
  mounts it at `/runpod-volume/huggingface-cache/hub` and the worker loads from there with no
  download. Without it the worker downloads into `HF_HOME` as before. The Lightning LoRA is
  always downloaded, because an endpoint caches one repo.
- **`qwen-image-edit-2511-nf4`** — 4-bit normal float via bitsandbytes. Halves residency
  again, so a 24 GB card clears the activation budget. The widest pool, and the largest
  expected quality cost.
- **`qwen-image-edit-2511`** — full bf16 does **not** fit. It still runs: the transformer
  is capped at the share of the card that leaves the activation headroom intact and
  accelerate keeps the remainder on the CPU, which is correct but slow. Ask for it only
  to check quality against fp8, never for throughput. This is the one alias exempt from
  the capacity guard below, because spilling is its documented behaviour.
- **`qwen-image-edit-2509-fp8` / `qwen-image-edit-2509`** — legacy aliases; same load as
  the matching 2511 alias so older Settings rows keep working.

**FLUX family.** `FLUX.1-Kontext-dev` is the FLUX instruction-edit model: it takes one
source image plus a prose instruction, has no negative prompt, and calls its guidance knob
`guidance_scale`. Its transformer is 23.8 GB against Qwen's 40.9, so it reaches a lower
memory floor at the same scheme. `FLUX.1-Krea-dev` is **text-to-image** — the plain
`FluxPipeline` has no image conditioning, so it cannot perform an instruction edit; it is
carried so that outcome is observed rather than assumed.

Both FLUX repos are **gated** (the endpoint template needs `HF_TOKEN`) and carry the
FLUX.1 [dev] Non-Commercial License, which constrains using their output as training data.

FLUX aliases post an extra load phase: `load:text_encoder_2`. FLUX carries two text
encoders (CLIP, then T5) where Qwen carries one, so the phase trail differs by family —
another reason to treat `phase` as a free-form string.

A worker that predates an alias rejects it as `invalid_input`, so deploy the image before
offering a new alias from the backend.

### Refused before any weight is fetched

The worker reads the card it landed on and refuses a job the card cannot serve, rather
than downloading tens of GB first and dying on an assert. Both come back as
`invalid_input` (a *successful* job carrying an error), because a retry would rent a
second card to fail the same way:

- the card's compute capability is below the alias's floor
- the card is smaller than the alias's weights plus the ~11 GiB denoising budget
---

## `lora-train`

One training target per job. One dataset, N targets, N jobs, N `.safetensors` files —
LoRAs are architecture-locked.

### Input

| Field | Type | Default | Notes |
|---|---|---|---|
| `dataset_zip_url` | string (https) | — | required; layout below |
| `family` | `"sdxl"` \| `"flux"` \| `"krea"` | — | required; see [Supported families](#supported-families) |
| `base_checkpoint` | object | — | `{id, hf_repo}` (fetched from the Hub at runtime) or `{id, url}` |
| `trigger_word` | string | — | required; already first in every caption |
| `output_name` | string | — | required; `[A-Za-z0-9][A-Za-z0-9._-]{0,79}`, names the files |
| `seed` | int | drawn | passed to ai-toolkit as `SEED` |
| `params` | object | family defaults | below |
| `final_samples` | object | — | optional; `{renders: [1–12 × {prompt, lora_weight, seed?, width?, height?}], every_checkpoint?: bool}`. Rendered after the last step, and also at every save when `every_checkpoint` is true, each at its own LoRA weight; a render without a seed uses the run's seed, and one without a size uses `params.resolution`. Ignored when `params.sample_prompt` is set |
| `upload` | object | — | required; use `token_url` |
| `progress_url`, `progress_secret` | string | — | recommended: runs last tens of minutes |

`params` (all optional; defaults differ per family):

| Param | Range | sdxl | flux | Maps to (ai-toolkit) |
|---|---|---|---|---|
| `epochs` | 1–200 | 10 | 10 | `train.steps` (with `repeats`, `batch_size`) |
| `repeats` | 1–100 | 10 | 10 | `datasets[0].num_repeats`. The API always sends it, set from the photo count unless Settings names one |
| `lr` | 1e-7–1e-2 | 1e-4 | 1e-4 | `train.lr` |
| `network_dim` | 1–256 | 32 | 16 | `network.linear` |
| `alpha` | 1–256 | 16 | 16 | `network.linear_alpha` |
| `resolution` | 256–1536 | 1024 | 1024 | `datasets[0].resolution` |
| `batch_size` | 1–16 | 1 | 1 | `train.batch_size` |
| `scheduler` | `constant`, `constant_with_warmup`, `cosine`, `cosine_with_restarts`, `linear` | constant | constant | `train.lr_scheduler` |
| `optimizer` | `adamw`, `adamw8bit`, `adafactor`, `prodigy`, `lion`, `lion8bit` | adamw8bit | adamw8bit | `train.optimizer` |
| `precision` | `bf16`, `fp16`, `fp32` | bf16 | bf16 | `train.dtype` |
| `save_every` | 1–50 **epochs**, ≤ `epochs` | 2 | 2 | `save.save_every` (steps) |
| `sample_prompt` | string | — | — | `sample.prompts`; absent ⇒ `train.disable_sampling` |

`krea` takes the `flux` column throughout.

**Epochs → steps.** Our contract counts epochs; ai-toolkit counts optimiser steps:

```
steps_per_epoch  = ceil(image_count * repeats / batch_size)
train.steps      = steps_per_epoch * epochs
save.save_every  = steps_per_epoch * save_every          (in steps)
save.max_step_saves_to_keep = total_steps // save_every_steps   (nothing is pruned)
```

Family-fixed, not user-settable: `model.arch` = `sdxl` (+`is_xl`) or `flux`
(+`is_flux`, `quantize`), and `train.noise_scheduler` = `ddpm` (SDXL) or `flowmatch`
(FLUX). `krea` carries the FLUX architecture flags, noise scheduler and sample settings —
it *is* a FLUX model, so `model.arch` is `flux` for it too.

### Dataset zip layout (fixed; produced by the backend)

```
manifest.json          {"trigger_word": "mei_person", "count": 30, "resolution": 1024}
images/000.png         image and caption share a stem
images/000.txt         caption, trigger word first
images/001.png
images/001.txt
…
```

Both families use the same layout. `.png`, `.jpg`, `.jpeg` are accepted; every image
must have a `.txt` sidecar and `manifest.count` must equal the number of images.

### Output

```jsonc
{"files": [
   {"pathname": "workflows/w1/runs/r1/mei_v1_sdxl_000000600.safetensors", "epoch": 2, "final": false},
   {"pathname": "workflows/w1/runs/r1/mei_v1_sdxl.safetensors",           "epoch": 10, "final": true}],
 "samples": ["workflows/w1/runs/r1/samples/…jpg"],
 "test_renders": [{"pathname": "workflows/w1/runs/r1/samples/…jpg", "prompt": "mei_person, cafe", "seed": 42, "lora_weight": 0.8, "width": 1024, "height": 1024, "epoch": 10}],
 "metrics": {"final_loss": 0.081, "wall_s": 2140.5},
 "seed": 42,
 "params": { /* effective params + family + resolved total steps */ }}
```

Files are ascending by step, final last. `samples` is empty unless `sample_prompt` or
`final_samples` was given. `test_renders` labels the `final_samples` images in the order
of `final_samples.renders`, with the seed and size each was rendered at and the epoch of
the checkpoint it was rendered with, oldest checkpoint first. It is empty otherwise. `final_loss` is `null` if the trainer's progress output could not be parsed —
progress parsing is best effort and never fails a run.

---

## `preview-render`

A batch of t2i renders on one trained LoRA — the Preview tab's weight sweep and test
grid in a single job, so the pipeline and LoRA load once.

### Input

| Field | Type | Default | Notes |
|---|---|---|---|
| `family` | `"sdxl"` \| `"flux"` \| `"krea"` | — | must match the LoRA's architecture; see [Supported families](#supported-families) |
| `base_checkpoint` | object | — | `{id, hf_repo}` or `{id, url}` |
| `lora_url` | string (https) | — | required |
| `renders` | array | — | 1–12 entries |
| `upload` | object | — | required; use `token_url` |
| `progress_url`, `progress_secret` | string | — | optional |

Each `renders[]` entry:

| Field | Type | Default | Notes |
|---|---|---|---|
| `prompt` | string | — | required |
| `negative` | string | `""` | ignored on FLUX and Krea (no negative prompt) |
| `lora_weight` | number | `1.0` | 0–2 |
| `seed` | int | drawn per render | keep it fixed across a weight sweep |
| `cfg` | number | sdxl `7.0`, flux/krea `3.5` | 0–20 |
| `steps` | int | sdxl `30`, flux/krea `28` | 1–100 |
| `sampler` | enum | sdxl `dpmpp_2m_karras`, flux/krea `flowmatch` | sdxl: `euler`, `euler_a`, `dpmpp_2m`, `dpmpp_2m_karras`, `ddim`; flux and krea: `flowmatch` only |
| `width`, `height` | int | `1024` | 256–2048, multiple of 8 |

### Output

```jsonc
{"renders": [
   {"pathname": "workflows/w1/preview/r1/job-9_01.png", "seed": 11, "lora_weight": 0.6},
   {"pathname": "workflows/w1/preview/r1/job-9_02.png", "seed": 11, "lora_weight": 0.8}],
 "timings": {"load_s": 38.4, "render_s": 61.2},
 "params": { /* the full effective input, minus upload/progress */ }}
```

---

## Errors

A job that cannot be completed returns an error **object** rather than raising, so RunPod
records a completed job whose output says what went wrong (an unhandled exception would
lose the reason and make an unretryable failure look retryable):

```jsonc
{"error": {"code": "invalid_input", "message": "steps must be between 1 and 100"}}
```

| Code | Meaning | Backend should |
|---|---|---|
| `invalid_input` | The input does not match this document | Fix and resubmit; never retry as-is |
| `download_failed` | An input URL was unreachable, 4xx, or over its size cap | Check the URL/expiry, then retry |
| `upload_failed` | Blob rejected an output, or no client token could be minted | Check token scope/expiry, then retry |
| `inference_failed` | `qwen-image-edit` pipeline failure (OOM, bad weights) | Retry, possibly on a larger GPU |
| `render_failed` | `preview-render` pipeline failure | as above |
| `training_failed` | ai-toolkit exited non-zero, or saved no checkpoint | Inspect logs; usually not auto-retryable |

Anything RunPod itself fails (worker crash, timeout, OOM-kill) surfaces through RunPod's
own job status, not through this object.
