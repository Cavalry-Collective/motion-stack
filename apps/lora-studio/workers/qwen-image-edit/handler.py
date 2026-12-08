"""RunPod serverless worker: one Qwen-Image-Edit instruction edit per job.

Produces dataset items (and Dataset Review refines — same contract, different source
image) for LoRA Studio. Torch and diffusers are imported inside the component loaders,
so the handler, its validation, its load plan and its tests import cleanly on a machine
with no GPU.
"""

from __future__ import annotations

import math
import os
import sys
import tempfile
import time
from dataclasses import dataclass, replace
from pathlib import Path

# The shared package sits beside the worker in the repo and at /common in the image;
# both are covered by putting the sibling directory on the path before importing it.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "common"))

import requests
from lorastudio_common import (
    BlobUploader,
    InputError,
    ProgressReporter,
    UploadTarget,
    download_to_path,
    draw_seed,
    init_sentry,
    optional_str,
    require_choice,
    require_dict,
    require_float,
    require_int,
    require_seed,
    require_str,
    require_url,
    run_guarded,
)

# Baked in at image build (see Dockerfile ARG/ENV GIT_SHA) so a job's progress trail
# names exactly which image revision served it.
REV = os.environ.get("GIT_SHA", "dev")
# Job `model` aliases → load plan.
# Official aliases use the full Diffusers repo; `fp8` quantises the transformer at load
# (see `_load_transformer`). There is no official fp8 *diffusers* checkpoint — the fp8
# files on the Hub are single-file ComfyUI weights. The bf16 alias is kept honest rather
# than pretending to fit: 57.7 GB of weights do not fit a 48 GB card, so `plan_load`
# marks it `spills_to_cpu` and accelerate leaves the overflow on the host — correct, but
# slow.
#
# How much each scheme shrinks bf16 weights, and the CUDA compute capability it needs.
# The capability floor is what decides the GPU pool, so it belongs beside the divisor
# rather than buried in the loader:
#   fp8  8.9 — torchao asserts it; excludes every Ampere card (A40, A6000, A100, 3090)
#   int8 8.0 — weight-only, dequantised to bf16 for the matmul, so Ampere qualifies
#   nf4  6.0 — bitsandbytes 4-bit; effectively every rentable card qualifies
# https://huggingface.co/docs/diffusers/main/en/quantization/torchao
# https://huggingface.co/docs/diffusers/main/en/quantization/bitsandbytes
QUANTISATIONS: dict[str, tuple[float, float]] = {
    "none": (1.0, 8.0),
    "fp8": (2.0, 8.9),
    "int8": (2.0, 8.0),
    "nf4": (4.0, 6.0),
}

# Modules nf4 must leave alone. These carry the timestep/text conditioning, the
# per-block modulation and the final projection — the parts whose error does not average
# out but steers every subsequent denoising step. See `_load_transformer`.
NF4_KEEP_PRECISE: tuple[str, ...] = (
    "time_text_embed",
    "img_in",
    "txt_in",
    "norm_out",
    "proj_out",
    "img_mod",
    "txt_mod",
)


@dataclass(frozen=True)
class ModelSpec:
    """How to resolve a job model alias to weights."""

    # Diffusers repo for text_encoder, VAE, pipeline scaffolding (and transformer when
    # no single-file override is set).
    base_repo: str
    quantisation: str
    # Which pipeline family assembles these weights. Qwen and FLUX name their components
    # differently and take their instruction differently, so this drives both the loaders
    # and the call in `build_editor`.
    pipeline_class: str = "qwen-edit"
    # bf16 footprints from the repo's own safetensors blob sizes. Carried per spec
    # because a FLUX transformer is 23.8 GB against Qwen's 40.9, and that difference is
    # what changes which cards can serve the alias.
    transformer_bf16_gb: float = 40.9
    text_encoder_bf16_gb: float = 16.6
    # Optional Comfy-style single-file transformer (HF repo id + filename).
    transformer_repo: str | None = None
    transformer_file: str | None = None
    # Optional step-distillation LoRA (HF repo id + filename). It is fetched at runtime
    # like every other weight, and it brings the scheduler it was distilled with.
    lora_repo: str | None = None
    lora_file: str | None = None

    @property
    def quantize_fp8(self) -> bool:
        return self.quantisation == "fp8"

    @property
    def min_compute_capability(self) -> float:
        return QUANTISATIONS[self.quantisation][1]


# Lightning: lightx2v's step-distilled LoRAs for Qwen-Image-Edit-2511 (Apache-2.0). The
# distilled model runs 8 (or 4) steps with no classifier-free guidance, against 28 steps
# with true CFG, which is two transformer passes per step. The bf16 file, not the fp8
# one: an informal comparison saw over-smoothed skin and face drift with fp8 only.
# https://huggingface.co/lightx2v/Qwen-Image-Edit-2511-Lightning
LIGHTNING_REPO = "lightx2v/Qwen-Image-Edit-2511-Lightning"


def lightning_scheduler_config() -> dict:
    """The scheduler the Lightning LoRAs were distilled with, copied from the authors'
    reference script. A distilled LoRA on the base model's own scheduler samples at the
    wrong noise levels. https://github.com/ModelTC/Qwen-Image-Lightning
    (generate_with_diffusers.py)"""
    return {
        "base_image_seq_len": 256,
        "base_shift": math.log(3),
        "invert_sigmas": False,
        "max_image_seq_len": 8192,
        "max_shift": math.log(3),
        "num_train_timesteps": 1000,
        "shift": 1.0,
        "shift_terminal": None,
        "stochastic_sampling": False,
        "time_shift_type": "exponential",
        "use_beta_sigmas": False,
        "use_dynamic_shifting": True,
        "use_exponential_sigmas": False,
        "use_karras_sigmas": False,
    }


MODEL_SPECS: dict[str, ModelSpec] = {
    "qwen-image-edit-2511-fp8": ModelSpec("Qwen/Qwen-Image-Edit-2511", "fp8"),
    "qwen-image-edit-2511": ModelSpec("Qwen/Qwen-Image-Edit-2511", "none"),
    # Same weights, same 20.7 GiB resident, but an 8.0 capability floor instead of 8.9 —
    # which is what admits the whole Ampere generation to the GPU pool.
    "qwen-image-edit-2511-int8": ModelSpec("Qwen/Qwen-Image-Edit-2511", "int8"),
    # Half the residency again (10.5 GiB), so a 24 GB card clears the activation budget
    # even before the reserve is measured down from its inferred 11 GiB.
    "qwen-image-edit-2511-nf4": ModelSpec("Qwen/Qwen-Image-Edit-2511", "nf4"),
    # int8 plus a Lightning LoRA, applied unfused on top of the quantised weights. The
    # caller sends the step count the file was distilled for, and cfg 1.
    "qwen-image-edit-2511-int8-lightning-8step": ModelSpec(
        "Qwen/Qwen-Image-Edit-2511", "int8",
        lora_repo=LIGHTNING_REPO,
        lora_file="Qwen-Image-Edit-2511-Lightning-8steps-V1.0-bf16.safetensors",
    ),
    "qwen-image-edit-2511-int8-lightning-4step": ModelSpec(
        "Qwen/Qwen-Image-Edit-2511", "int8",
        lora_repo=LIGHTNING_REPO,
        lora_file="Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors",
    ),
    # Legacy Settings / jobs still resolve after the 2511 cutover.
    "qwen-image-edit-2509-fp8": ModelSpec("Qwen/Qwen-Image-Edit-2511", "fp8"),
    "qwen-image-edit-2509": ModelSpec("Qwen/Qwen-Image-Edit-2511", "none"),
    # --- FLUX family (specs/007-dataset-start-latency, candidates 4 and 5) ------------
    #
    # Both repos are gated and carry the FLUX.1 [dev] Non-Commercial License, which is a
    # constraint on using their output as training data — a business decision, not a
    # technical one. `HF_TOKEN` on the endpoint template is what makes the fetch work.
    #
    # Kontext is the FLUX instruction-edit model: it takes `image=` plus a prose `prompt=`
    # as the edit instruction. Its transformer is 23.8 GB against Qwen's 40.9, so it
    # reaches a lower memory floor at the same quantisation. Text encoders are CLIP
    # (0.25 GB) + T5 (9.52 GB) rather than Qwen2.5-VL.
    "flux-kontext-dev-int8": ModelSpec(
        "black-forest-labs/FLUX.1-Kontext-dev", "int8",
        pipeline_class="flux-kontext", transformer_bf16_gb=23.8, text_encoder_bf16_gb=9.77,
    ),
    "flux-kontext-dev-nf4": ModelSpec(
        "black-forest-labs/FLUX.1-Kontext-dev", "nf4",
        pipeline_class="flux-kontext", transformer_bf16_gb=23.8, text_encoder_bf16_gb=9.77,
    ),
    # Krea is text-to-image. It has no documented path for editing a source image against
    # an instruction, so it is expected to fail this step. Carried at the operator's
    # direction so the outcome is observed and recorded rather than assumed
    # (spec FR-015). `flux` here is the plain FluxPipeline — no `image=` parameter.
    "flux-krea-dev-nf4": ModelSpec(
        "black-forest-labs/FLUX.1-Krea-dev", "nf4",
        pipeline_class="flux", transformer_bf16_gb=23.8, text_encoder_bf16_gb=9.77,
    ),
}
# Back-compat name used in a few tests / docs.
MODEL_REPOS = {name: (spec.base_repo, spec.quantize_fp8) for name, spec in MODEL_SPECS.items()}
DEFAULT_MODEL = "qwen-image-edit-2511-fp8"
MAX_SOURCE_BYTES = 64 * 1024 * 1024

# Where RunPod mounts the endpoint's cached model, in Hugging Face cache layout. Present
# only when the endpoint's Model field names a repo; workers placed on a host that holds
# it read the weights there and download nothing.
# https://docs.runpod.io/serverless/endpoints/model-caching
RUNPOD_MODEL_CACHE = Path("/runpod-volume/huggingface-cache/hub")


def cached_snapshot(repo: str, cache_root: Path = RUNPOD_MODEL_CACHE) -> str | None:
    """The local snapshot of `repo` in RunPod's model cache, or None when it is absent."""
    snapshots = cache_root / f"models--{repo.replace('/', '--')}" / "snapshots"
    ref = snapshots.parent / "refs" / "main"
    if ref.is_file() and (snapshots / ref.read_text().strip()).is_dir():
        return str(snapshots / ref.read_text().strip())
    found = sorted(path for path in snapshots.glob("*") if path.is_dir())
    return str(found[0]) if found else None


# Pipelines are expensive to build (tens of GB of weights) and cheap to keep, so the
# first job of a cold worker pays for every job after it.
_EDITORS: dict[str, object] = {}

# --- load plan -------------------------------------------------------------------
#
# Component footprints in bf16, taken from the repo's own safetensors blob sizes
# (https://huggingface.co/api/models/Qwen/Qwen-Image-Edit-2511?blobs=true) rather
# than estimated: ~57.7 GB of weights in total (same class as 2509).
TRANSFORMER_BF16_GB = 40.9  # 5 shards, largest 10.0 GB
TEXT_ENCODER_BF16_GB = 16.6  # 4 shards, largest 5.0 GB
VAE_BF16_GB = 0.25
# Sharded checkpoints are read one shard at a time, so a placed load only ever holds one
# shard in host RAM: "This keeps memory usage low, only requiring enough memory for the
# model size and the largest shard size."
# https://huggingface.co/docs/diffusers/v0.39.0/en/optimization/memory
LARGEST_SHARD_GB = 10.0
# Weights are not the whole story. A plan can be load-solvent and still
# inference-insolvent: the first fix here placed 37.3 GiB of weights, reached infer, and
# died with "Tried to allocate 5.06 GiB ... 377 MiB free; 37.56 GiB allocated by
# PyTorch, 5.96 GiB reserved but unallocated".
#
# So the real cost of denoising 1024x1024 is not the 5.06 GiB it asked for: it is that
# allocation *plus* the 5.96 GiB the caching allocator was already holding in fragmented
# reserve — ~11 GiB of card that has to be free before the first step runs. Budgeting
# only the 5.06 GiB is what made 7.1 GiB of nominal headroom look survivable when it was
# not. `PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True` in the Dockerfile should
# recover much of the fragmented half, but the budget does not bet on it.
ACTIVATION_HEADROOM_GB = 11.0
# Ceiling on what accelerate may leave on the host when the weights do not fit, so a
# spilling plan cannot trade a CUDA OOM for a host OOM.
HOST_SPILL_BUDGET_GB = 24.0
# What to assume when the driver cannot be asked (no CUDA, as on a laptop running the
# tests). Only reached off-GPU, where nothing is loaded anyway — a running worker always
# has a real answer, which is the whole point of reading it rather than assuming 44.4.
FALLBACK_VRAM_GB = 44.4


@dataclass(frozen=True)
class DeviceCapacity:
    """What card this worker actually landed on.

    Read per job rather than assumed. A hardcoded 44.4 GiB is right for exactly one
    class of card and silently wrong for every other, which is what stopped any smaller
    card from being added to the endpoint's pool no matter what the measurement said.
    """

    name: str
    total_vram_gb: float
    compute_capability: float | None

    @property
    def is_real_gpu(self) -> bool:
        return self.compute_capability is not None


def read_device_capacity() -> DeviceCapacity:
    """Ask the driver what it has. Never raises — a probe is not worth failing a job for.

    `mem_get_info` reports the free/total the allocator can actually reach, which is the
    figure a load plan must budget against; `total_memory` from the device properties
    includes memory the driver has already reserved and reads high.
    https://docs.pytorch.org/docs/stable/generated/torch.cuda.mem_get_info.html
    """
    try:
        import torch

        if not torch.cuda.is_available():
            return DeviceCapacity("cpu", FALLBACK_VRAM_GB, None)
        _free, total_bytes = torch.cuda.mem_get_info()
        major, minor = torch.cuda.get_device_capability()
        return DeviceCapacity(
            name=torch.cuda.get_device_name(),
            total_vram_gb=round(total_bytes / 1024**3, 2),
            compute_capability=float(f"{major}.{minor}"),
        )
    except Exception:
        return DeviceCapacity("unknown", FALLBACK_VRAM_GB, None)


@dataclass(frozen=True)
class LoadPlan:
    """How to build a pipeline, and what that is expected to cost.

    Pure data derived from the alias — computed and asserted in tests, so the memory
    arithmetic behind the loader lives somewhere that can be checked without a GPU.
    """

    repo: str
    quantisation: str
    pipeline_class: str
    device_map: str
    max_memory: dict
    park_text_encoder: bool
    resident_vram_gb: float
    inference_headroom_gb: float
    fits_inference: bool
    host_ram_peak_gb: float
    spills_to_cpu: bool
    # What this alias needs to run entirely on the card: unclamped weights plus the
    # activation budget. `fits_inference` cannot answer that — `plan_load` clamps the
    # transformer to whatever is left and spills the remainder, so it is true even on a
    # card far too small, and the cost shows up as a ~3x slower job instead of an error.
    required_vram_gb: float = 0.0
    # The card this plan was sized against, so a progress trail says which one it was
    # rather than leaving it to be inferred.
    device_vram_gb: float = FALLBACK_VRAM_GB
    device_name: str = "unknown"
    device_compute_capability: float | None = None
    transformer_repo: str | None = None
    transformer_file: str | None = None
    lora_repo: str | None = None
    lora_file: str | None = None

    @property
    def quantize_fp8(self) -> bool:
        return self.quantisation == "fp8"

    @property
    def min_compute_capability(self) -> float:
        return QUANTISATIONS[self.quantisation][1]


def plan_load(model: str, *, vram_gb: float, device: DeviceCapacity | None = None) -> LoadPlan:
    """Size the load for `model` on a `vram_gb` card.

    `vram_gb` is required. It used to default to a hardcoded 44.4, which is the driver
    figure for one class of card and wrong for every other — so no smaller card could be
    added to the endpoint's pool safely regardless of what a measurement showed. The
    caller reads it from the device (`read_device_capacity`).

    Two failures shaped this, both observed on the deployed worker:

    1. **Host OOM during load.** `from_pretrained(...).to("cuda")` passes no
       `device_map`, which diffusers documents as "Defaults to `None`, meaning that the
       model will be loaded on CPU", with `low_cpu_mem_usage` promising only "not ...
       more than 1x model size in CPU memory (including peak memory) while loading".
       1x is 57.7 GB here. Fixed by placing each component as it loads.
       https://huggingface.co/docs/diffusers/v0.39.0/en/api/models/auto_model

    2. **CUDA OOM at infer.** Placing all three components left 37.3 GiB of weights on a
       44.4 GiB card and nothing for activations. Fixed by parking the text encoder on
       the host — it encodes one short prompt per job, so it is the cheapest 16.6 GiB to
       give back — and by capping the transformer's share of the card so that what is
       left is never smaller than `ACTIVATION_HEADROOM_GB`.
    """
    if model not in MODEL_SPECS:
        raise InputError(f"model must be one of {', '.join(MODEL_SPECS)}")
    spec = MODEL_SPECS[model]
    # Single-file community weights are already ~fp8-sized (~20 GB); treat like quantised
    # for the memory budget when a transformer override is present.
    already_compact = spec.transformer_file is not None
    divisor = 2.0 if already_compact else QUANTISATIONS[spec.quantisation][0]
    transformer_gb = spec.transformer_bf16_gb / divisor
    # What the transformer may take: the card, less the activation headroom, less the
    # VAE that sits beside it. `max_memory` enforces it — "Pass a dictionary mapping
    # maximum memory usage to each device to enforce a limit. By default, Diffusers uses
    # the maximum amount available", which is exactly the behaviour that ate the
    # headroom. https://huggingface.co/docs/diffusers/v0.39.0/en/optimization/memory
    gpu_budget = vram_gb - ACTIVATION_HEADROOM_GB - VAE_BF16_GB
    on_gpu = min(transformer_gb, gpu_budget)
    spilled = transformer_gb - on_gpu
    # The encoder is parked to buy the transformer its headroom on a 48 GB card. A card with
    # room for it beside the whole transformer and the full headroom keeps it resident:
    # streaming 16.6 GB of encoder over PCIe was half of every Lightning image's time.
    park_text_encoder = spilled > 0 or (
        vram_gb - on_gpu - VAE_BF16_GB - ACTIVATION_HEADROOM_GB < spec.text_encoder_bf16_gb
    )
    parked_gb = spec.text_encoder_bf16_gb if park_text_encoder else 0.0
    resident = on_gpu + VAE_BF16_GB + (spec.text_encoder_bf16_gb - parked_gb)
    return LoadPlan(
        repo=spec.base_repo,
        quantisation=spec.quantisation,
        pipeline_class=spec.pipeline_class,
        device_map="auto",
        max_memory={0: f"{gpu_budget:.1f}GiB", "cpu": f"{HOST_SPILL_BUDGET_GB:.1f}GiB"},
        park_text_encoder=park_text_encoder,
        resident_vram_gb=round(resident, 2),
        inference_headroom_gb=round(vram_gb - resident, 2),
        fits_inference=vram_gb - resident >= ACTIVATION_HEADROOM_GB,
        # The parked text encoder is resident in host RAM for the worker's whole life;
        # the transformer's shards are transient and it loads first, so they overlap
        # with nothing.
        host_ram_peak_gb=round(max(LARGEST_SHARD_GB, parked_gb + spilled), 2),
        spills_to_cpu=spilled > 0,
        required_vram_gb=round(transformer_gb + VAE_BF16_GB + ACTIVATION_HEADROOM_GB, 2),
        device_vram_gb=vram_gb,
        device_name=device.name if device else "unknown",
        device_compute_capability=device.compute_capability if device else None,
        transformer_repo=spec.transformer_repo,
        transformer_file=spec.transformer_file,
        lora_repo=spec.lora_repo,
        lora_file=spec.lora_file,
    )


def _reset_peak_memory() -> None:
    """Zero the allocator's high-water marks so the next reading is this job's alone."""
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.reset_peak_memory_stats()
    except Exception:
        pass


def _peak_memory_metrics() -> dict:
    """What denoising actually cost, which is the number `ACTIVATION_HEADROOM_GB` guesses.

    The 11 GiB reserve was inferred from one OOM message: a 5.06 GiB allocation that
    failed with 5.96 GiB already held by the caching allocator in fragments too small to
    reuse. `reserved - allocated` is that fragmented half. If it reads near zero then
    `PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True` is doing its job and the reserve
    can come down toward the allocation alone — which is what lets a smaller card in.
    https://docs.pytorch.org/docs/stable/notes/cuda.html#memory-management
    """
    try:
        import torch

        if not torch.cuda.is_available():
            return {}
        allocated = torch.cuda.max_memory_allocated() / 1024**3
        reserved = torch.cuda.max_memory_reserved() / 1024**3
        return {
            "peak_allocated_gb": round(allocated, 2),
            "peak_reserved_gb": round(reserved, 2),
            "fragmentation_gb": round(reserved - allocated, 2),
        }
    except Exception:
        return {}


def check_device_can_run(plan: LoadPlan, device: DeviceCapacity) -> None:
    """Refuse a card that cannot serve this plan, before a single weight is fetched.

    Both refusals are `InputError`, so they come back as a *successful* job carrying an
    error rather than raising: RunPod retries a genuine failure, and retrying on a card
    that cannot run the alias burns a second rental to fail the same way. The A6000 that
    died on torchao's `CUDA>=8.9` assert did so after downloading tens of GB first.
    """
    if not device.is_real_gpu:
        return

    if device.compute_capability < plan.min_compute_capability:
        raise InputError(
            f"{plan.quantisation} needs CUDA compute capability "
            f">= {plan.min_compute_capability}; this worker landed on "
            f"{device.name} ({device.compute_capability}). Remove it from the endpoint's "
            f"GPU list, or pick an alias with a lower floor."
        )

    # The bf16 alias is documented as spilling by design — 57.7 GB of weights fit no
    # rentable card, and accepting a slow host-offloaded run is the point of keeping it.
    # Every quantised alias exists precisely to avoid that, so for those a spill means
    # the card is the wrong size and the job should say so rather than run 3x slow.
    if plan.quantisation != "none" and plan.device_vram_gb < plan.required_vram_gb:
        shortfall = round(plan.required_vram_gb - plan.device_vram_gb, 2)
        raise InputError(
            f"{plan.quantisation} needs {plan.required_vram_gb} GiB "
            f"({plan.resident_vram_gb} GiB of weights plus {ACTIVATION_HEADROOM_GB} GiB "
            f"to denoise); {device.name} has {plan.device_vram_gb} GiB — "
            f"{shortfall} GiB short. Remove it from the endpoint's GPU list, or pick an "
            f"alias with a smaller footprint."
        )


def parse_input(job_input: dict) -> dict:
    require_dict(job_input, "input")
    width = require_int(job_input, "width", minimum=256, maximum=2048, default=1024)
    height = require_int(job_input, "height", minimum=256, maximum=2048, default=1024)
    for name, value in (("width", width), ("height", height)):
        # The VAE downsamples by 8 and the transformer patchifies by 2.
        if value % 16:
            raise InputError(f"{name} must be a multiple of 16")
    reference_image_urls = job_input.get("reference_image_urls") or []
    if not isinstance(reference_image_urls, list) or any(
        not isinstance(url, str) for url in reference_image_urls
    ):
        raise InputError("reference_image_urls must be a list of URLs")
    if len(reference_image_urls) > 2:
        raise InputError("reference_image_urls supports at most two additional images")
    return {
        "source_image_url": require_url(job_input, "source_image_url"),
        "reference_image_urls": reference_image_urls,
        "instruction": require_str(job_input, "instruction"),
        "negative": optional_str(job_input, "negative", "") or "",
        "width": width,
        "height": height,
        "cfg": require_float(job_input, "cfg", minimum=1.0, maximum=20.0, default=4.0),
        "steps": require_int(job_input, "steps", minimum=1, maximum=100, default=28),
        "seed": require_seed(job_input),
        "model": require_choice(job_input, "model", tuple(MODEL_SPECS), default=DEFAULT_MODEL),
        "output_name": optional_str(job_input, "output_name"),
    }


def _round_to_grid(value: float) -> int:
    """Nearest multiple of 16 the transformer can accept, inside the input bounds."""
    return max(256, min(2048, round(value / 16) * 16))


def preserve_source_aspect(
    source_width: int, source_height: int, width: int, height: int
) -> tuple[int, int]:
    """Keep the source framing when the caller uses the default square canvas.

    Qwen otherwise resamples a portrait reference into a square before editing, which
    changes camera distance and body proportions. Explicit non-square dimensions remain
    authoritative; only the default square request is adapted to the source ratio.

    The requested canvas is read as a *pixel budget*, not as a bounding box. Fitting the
    source ratio inside the box instead pins the long edge and lets the short edge fall
    where the ratio puts it, so a 2:3 portrait against the default 1024 square used to
    generate 688x1024 — two thirds of the pixels the model was asked for. Qwen Image Edit
    is trained around one megapixel and goes soft below it (and starts duplicating
    subjects well above it), so holding the area constant and moving both edges is what
    keeps a portrait as sharp as a square. Held constant, 2:3 lands on 832x1248 — one of
    the three sizes Qwen's own hosted product normalises to.
    """
    if width != height or source_width <= 0 or source_height <= 0:
        return width, height
    ratio = source_width / source_height
    if 0.95 <= ratio <= 1.05:
        return width, height
    target_pixels = width * height
    return _round_to_grid(math.sqrt(target_pixels * ratio)), _round_to_grid(
        math.sqrt(target_pixels / ratio)
    )


def crop_to_requested_size(image, width: int, height: int):
    """Bring a result Qwen sized for itself back to the size the job asked for.

    Some builds normalise to a square canvas whatever `width`/`height` say. Center-crop
    rather than stretch so identity geometry is not distorted. This resamples, so it
    costs detail — it is a safety net, not a resize step, and `preserve_source_aspect`
    asking for a size on Qwen's own grid is what keeps it from firing.

    Module scope with a call-time PIL import, so the branch is reachable from a test on a
    machine with no GPU. Inside the editor closure it was not, and shipped referencing an
    `Image` name nothing had imported.
    """
    if image.size == (width, height):
        return image
    from PIL import Image, ImageOps

    return ImageOps.fit(
        image, (width, height), method=Image.Resampling.LANCZOS, centering=(0.5, 0.5)
    )


# --- component loaders -----------------------------------------------------------
#
# One loader per weight-bearing component instead of one pipeline-wide call, for two
# reasons: each `from_pretrained` places its own weights (so the 40.9 GB transformer is
# never resident in host RAM), and the phase posted before each step names the component
# a future death happened in. Loading components separately and handing them to the
# pipeline is the documented assembly order — see the torchao "Serializing and
# Deserializing quantized models" example, which loads a transformer with
# `subfolder=` + `quantization_config=` and passes it to `FluxPipeline.from_pretrained`:
# https://huggingface.co/docs/diffusers/v0.39.0/en/quantization/torchao
# Qwen carries one text encoder (Qwen2.5-VL); the FLUX families carry two (CLIP, then
# T5). The step names are what a progress trail shows, so a worker killed mid-load still
# names the component it died in — which means they have to match the family.
LOAD_STEPS = ("transformer", "text_encoder", "vae", "pipeline")
FLUX_LOAD_STEPS = ("transformer", "text_encoder", "text_encoder_2", "vae", "pipeline")


def load_steps_for(pipeline_class: str) -> tuple[str, ...]:
    return FLUX_LOAD_STEPS if pipeline_class.startswith("flux") else LOAD_STEPS


def assemble(plan: LoadPlan, progress, loaders: dict):
    """Run the loaders in `LOAD_STEPS` order, posting `load:<step>` before each one.

    The sequencing lives here, apart from the CUDA-only loaders it drives, so the phase
    trail this worker reports is testable on a machine with no GPU.
    """
    parts: dict[str, object] = {}
    for step in load_steps_for(plan.pipeline_class):
        progress.post(f"load:{step}", metrics=_plan_metrics(plan))
        parts[step] = loaders[step](plan, parts)
    return parts["pipeline"]


def _plan_metrics(plan: LoadPlan) -> dict:
    """Ride along with every load post so the plan a worker actually chose is visible in
    the job's progress trail — the arithmetic below is asserted in tests, but only the
    running worker knows which card it landed on."""
    return {
        "vram_gb": plan.resident_vram_gb,
        "headroom_gb": plan.inference_headroom_gb,
        "fits_inference": plan.fits_inference,
        "spills_to_cpu": plan.spills_to_cpu,
        "pipeline_class": plan.pipeline_class,
        # Which card, and how big it really is. Without these a progress trail cannot
        # say whether a plan was sized against the card it ran on or against a guess.
        "device_vram_gb": plan.device_vram_gb,
        "device_name": plan.device_name,
        "compute_capability": plan.device_compute_capability,
        "quantisation": plan.quantisation,
        "text_encoder": "host" if plan.park_text_encoder else "gpu",
    }


def _load_transformer(plan: LoadPlan, parts: dict):
    """The 40.9 GB component. Quantisation happens inside this call, as the weights are
    read, so there is no separate `load:quantize` phase to post.

    Abliterated (and any future Comfy single-file) aliases set `transformer_file` and
    load that UNet while text_encoder/VAE stay on the official Diffusers repo.
    """
    import torch
    from diffusers import AutoModel

    if plan.transformer_repo and plan.transformer_file:
        return _load_transformer_single_file(plan)

    kwargs = {
        "subfolder": "transformer",
        "torch_dtype": torch.bfloat16,
        # Placed as it loads rather than after: `device_map` is what keeps the weights
        # out of host RAM, and "auto" is the value diffusers documents for placing a
        # single model (its example is the FLUX transformer, the same shape of problem).
        # `max_memory` is what stops "auto" filling the card to the brim and leaving
        # nothing for activations — the second OOM this worker hit.
        # https://huggingface.co/docs/diffusers/v0.39.0/en/optimization/memory
        "device_map": plan.device_map,
        "max_memory": plan.max_memory,
    }
    if plan.quantisation == "int8":
        from diffusers import TorchAoConfig
        from torchao.quantization import Int8WeightOnlyConfig

        # int8 weight-only: the weights are stored in int8 and dequantised to bfloat16
        # for the matmul, so it needs no fp8 tensor cores and clears compute capability
        # 8.0 — which is what admits A40, A6000 and A100 to the pool. Same 20.7 GiB
        # residency as fp8. Weight-only rather than dynamic-activation deliberately:
        # quantising activations too would change a second variable in the same step.
        # https://huggingface.co/docs/diffusers/main/en/quantization/torchao
        kwargs["quantization_config"] = TorchAoConfig(Int8WeightOnlyConfig())
    elif plan.quantisation == "nf4":
        from diffusers import BitsAndBytesConfig

        # nf4 — the 4-bit normal-float type from the QLoRA paper, which bitsandbytes
        # supports from compute capability 6.0. Halves residency again (10.5 GiB), so a
        # 24 GB card clears the activation budget even at the unmeasured 11 GiB reserve.
        # `bnb_4bit_compute_dtype` must match the pipeline's dtype or every matmul pays
        # a cast. https://huggingface.co/docs/diffusers/main/en/quantization/bitsandbytes
        #
        # `llm_int8_skip_modules` is load-bearing, not tuning. bitsandbytes quantises
        # round-to-nearest into 16 buckets with no view of what that does to the output,
        # and a diffusion model has no error correction: a shifted noise estimate at step
        # N becomes the latent for N+1, so the error compounds over all 28 steps until
        # the image is structured artefact rather than subject. Quantising every Linear
        # produced exactly that — a uniform mosaic over the whole frame, with the
        # instruction no longer followed (specs/007-dataset-start-latency).
        #
        # The embedding, modulation and output-projection layers carry the conditioning
        # and the final decode, so they are the ones that must stay in higher precision.
        kwargs["quantization_config"] = BitsAndBytesConfig(
            load_in_4bit=True,
            bnb_4bit_quant_type="nf4",
            bnb_4bit_compute_dtype=torch.bfloat16,
            # A second quantisation of the constants: ~0.4 bits/param back at no
            # measurable quality cost, which buys margin for the skips above.
            bnb_4bit_use_double_quant=True,
            llm_int8_skip_modules=list(NF4_KEEP_PRECISE),
        )
    elif plan.quantize_fp8:
        from diffusers import TorchAoConfig
        from torchao.quantization import Float8DynamicActivationFloat8WeightConfig

        # fp8 dynamic-activation quantisation — the memory/quality trade-off diffusers
        # recommends, and the constraint that sets this worker's GPU pin: torchao
        # asserts CUDA compute capability >= 8.9. Ada (L40, L40S, RTX 6000 Ada, 4090)
        # and Blackwell qualify; all of Ampere (A40, A6000, A100, A5000, 3090) is
        # excluded. An A6000 left in the endpoint's GPU list killed a whole run on that
        # assert (README, 2026-08-03), so the pin and this line have to stay in step.
        # https://huggingface.co/docs/diffusers/v0.39.0/en/quantization/torchao
        kwargs["quantization_config"] = TorchAoConfig(
            Float8DynamicActivationFloat8WeightConfig()
        )
    return AutoModel.from_pretrained(plan.repo, **kwargs)


def _load_transformer_single_file(plan: LoadPlan):
    """Load a ComfyUI-style single-file transformer, config from the official base repo.

    A community single-file transformer can be loaded alongside the official
    Diffusers components when explicitly configured by a future worker build.
    """
    import torch
    from diffusers import AutoModel
    from huggingface_hub import hf_hub_download

    weight_path = hf_hub_download(
        repo_id=plan.transformer_repo,
        filename=plan.transformer_file,
    )
    # Prefer Diffusers' single-file loader when the class supports it; otherwise
    # instantiate from the base config and load the state dict.
    try:
        transformer = AutoModel.from_single_file(
            weight_path,
            config=plan.repo,
            subfolder="transformer",
            torch_dtype=torch.bfloat16,
        )
    except (TypeError, ValueError, OSError, AttributeError):
        transformer = AutoModel.from_pretrained(
            plan.repo,
            subfolder="transformer",
            torch_dtype=torch.bfloat16,
            low_cpu_mem_usage=True,
        )
        from safetensors.torch import load_file

        state = load_file(weight_path)
        missing, unexpected = transformer.load_state_dict(state, strict=False)
        if missing and len(missing) > len(state) * 0.25:
            raise InputError(
                "single-file transformer weights do not match the Qwen-Image-Edit "
                f"architecture (missing {len(missing)} keys, unexpected {len(unexpected)}). "
                "The community file may be Comfy-only — convert to Diffusers or pick "
                "qwen-image-edit-2511-fp8."
            ) from None

    if plan.device_map:
        # Single-file load usually lands on CPU; place like the sharded path.
        try:
            transformer.to("cuda")
        except Exception:
            # Fall back to accelerate-style max_memory placement when .to fails (OOM).
            pass
    return transformer


def _load_text_encoder(plan: LoadPlan, parts: dict):
    """Qwen2.5-VL, 16.6 GB, and a transformers class rather than a diffusers one — the
    repo's own `model_index.json` names it `Qwen2_5_VLForConditionalGeneration`. Note
    `dtype=`: transformers v5 renamed `torch_dtype` (diffusers still uses the old name).
    https://huggingface.co/docs/transformers/v5.14.0/en/main_classes/model

    Parked on the host. It runs once per job on a short prompt, so 16.6 GiB of card is a
    poor trade for it, and giving that back is what buys the transformer its activation
    headroom. No `device_map`, so it loads to the CPU and stays there.
    """
    import torch

    if plan.pipeline_class.startswith("flux"):
        # FLUX's first encoder is CLIP — 0.25 GB, small enough that parking it would cost
        # more in hook overhead than it saves, so it goes straight to the card.
        from transformers import CLIPTextModel

        clip = CLIPTextModel.from_pretrained(
            plan.repo, subfolder="text_encoder", dtype=torch.bfloat16
        )
        return clip.to("cuda") if plan.device_map else clip

    from transformers import Qwen2_5_VLForConditionalGeneration

    text_encoder = Qwen2_5_VLForConditionalGeneration.from_pretrained(
        plan.repo, subfolder="text_encoder", dtype=torch.bfloat16
    )
    if plan.park_text_encoder:
        _park_on_host(text_encoder)
    elif plan.device_map:
        text_encoder = text_encoder.to("cuda")
    return text_encoder


def _load_text_encoder_2(plan: LoadPlan, parts: dict):
    """FLUX's T5, 9.52 GB — the one worth parking, for the same reason Qwen's 16.6 GB
    encoder is: it runs once per job on a short prompt, so holding it on the card trades
    activation headroom for nothing."""
    import torch
    from transformers import T5EncoderModel

    t5 = T5EncoderModel.from_pretrained(
        plan.repo, subfolder="text_encoder_2", dtype=torch.bfloat16
    )
    if plan.park_text_encoder:
        _park_on_host(t5)
    elif plan.device_map:
        t5 = t5.to("cuda")
    return t5


def _park_on_host(text_encoder) -> None:
    """Keep a text encoder's weights on the CPU, streaming blocks to the GPU only while
    it runs.

    Group offloading rather than a bare CPU module, because the pipeline has to survive
    the mixed placement: `DiffusionPipeline._execution_device` asks each component for a
    group-onload device *first* and returns it, "so that the intermediates required for
    computation (latents, prompt embeddings, etc.) can be created on the correct
    device". A text encoder simply left on the CPU with no hooks would instead drag
    `_execution_device` down to `self.device`. `apply_group_offloading` is also the call
    the memory guide documents for a pipeline's transformers text encoder, which is not
    a `ModelMixin` and so has no `enable_group_offload` of its own; its hook offloads
    the weights on registration, so this is safe wherever the module currently sits.
    https://huggingface.co/docs/diffusers/v0.39.0/en/optimization/memory

    `enable_model_cpu_offload` is the wrong tool here: it would shuttle the 20 GiB
    transformer off the card to make room for the encoder on every job, and diffusers
    refuses to combine it with group offloading anyway.
    """
    import torch
    from diffusers.hooks import apply_group_offloading

    apply_group_offloading(
        text_encoder,
        onload_device=torch.device("cuda"),
        offload_device=torch.device("cpu"),
        offload_type="block_level",
        # The value the guide's own text-encoder example uses. Streams are deliberately
        # off: they need pinned host memory worth 2x the model.
        num_blocks_per_group=2,
    )


def _load_vae(plan: LoadPlan, parts: dict):
    import torch
    from diffusers import AutoModel

    # AutoencoderKLQwenImage rejects device_map (confirmed on a live worker) — and at
    # ~0.25 GB it doesn't need shard streaming; a plain load + .to() is fine.
    vae = AutoModel.from_pretrained(plan.repo, subfolder="vae", torch_dtype=torch.bfloat16)
    return vae.to("cuda") if plan.device_map else vae


def _load_pipeline(plan: LoadPlan, parts: dict):
    """Assembly only: every weight-bearing component is passed in already placed, so this
    call reads just the tokenizer, processor and scheduler.

    Deliberately no `.to("cuda")` — the components carry an accelerate device map, and
    moving a device-mapped pipeline requires `reset_device_map()` first:
    https://huggingface.co/docs/diffusers/v0.39.0/en/using-diffusers/loading
    """
    import torch

    if plan.pipeline_class.startswith("flux"):
        # Kontext is the instruction-edit pipeline; plain Flux is text-to-image and is
        # only here because Krea ships as one. Both take the same components.
        if plan.pipeline_class == "flux-kontext":
            from diffusers import FluxKontextPipeline as Pipeline
        else:
            from diffusers import FluxPipeline as Pipeline

        return Pipeline.from_pretrained(
            plan.repo,
            transformer=parts["transformer"],
            text_encoder=parts["text_encoder"],
            text_encoder_2=parts["text_encoder_2"],
            vae=parts["vae"],
            torch_dtype=torch.bfloat16,
        )

    from diffusers import FlowMatchEulerDiscreteScheduler, QwenImageEditPlusPipeline

    extra = {}
    if plan.lora_file:
        extra["scheduler"] = FlowMatchEulerDiscreteScheduler.from_config(
            lightning_scheduler_config()
        )
    pipeline = QwenImageEditPlusPipeline.from_pretrained(
        plan.repo,
        transformer=parts["transformer"],
        text_encoder=parts["text_encoder"],
        vae=parts["vae"],
        torch_dtype=torch.bfloat16,
        **extra,
    )
    if plan.lora_file:
        # Unfused: PEFT keeps the adapter in bf16 beside the int8 base weights, which
        # avoids a bf16 copy of the 40.9 GB transformer in host RAM to fuse into.
        pipeline.load_lora_weights(plan.lora_repo, weight_name=plan.lora_file)
    return pipeline


CUDA_LOADERS = {
    "transformer": _load_transformer,
    "text_encoder": _load_text_encoder,
    "text_encoder_2": _load_text_encoder_2,
    "vae": _load_vae,
    "pipeline": _load_pipeline,
}


def build_editor(model: str, progress, *, loaders: dict | None = None):
    """Return `editor(source_path, params) -> PIL.Image`, loading the pipeline once."""
    if model in _EDITORS:
        return _EDITORS[model]
    # One pipeline per worker. Two aliases share a 20 GiB transformer only in name, so
    # keeping the old one while loading the next would run the card out of memory.
    _evict_editors()

    # Ask the driver what it has before planning against it, and refuse a card that
    # cannot serve the alias before any weight is fetched.
    device = read_device_capacity()
    plan = plan_load(model, vram_gb=device.total_vram_gb, device=device)
    check_device_can_run(plan, device)
    snapshot = cached_snapshot(plan.repo, RUNPOD_MODEL_CACHE)
    plan = replace(plan, repo=snapshot or plan.repo)

    pipeline = assemble(plan, progress, loaders or CUDA_LOADERS)
    encode_seconds = _time_prompt_encoding(pipeline)

    def editor(source_path: str, params: dict):
        # Imported here, not at build time, so `build_editor` itself can be exercised
        # with fake loaders on a machine with no torch. After the first job this costs a
        # `sys.modules` lookup.
        import torch
        from diffusers.utils import load_image

        source = load_image(source_path).convert("RGB")
        reference_images = [
            load_image(url).convert("RGB") for url in params.get("reference_image_urls", [])
        ]
        output_width, output_height = preserve_source_aspect(
            source.width, source.height, params["width"], params["height"]
        )
        params["width"], params["height"] = output_width, output_height
        generator = torch.Generator(device="cuda").manual_seed(params["seed"])
        common = {
            "prompt": params["instruction"],
            "num_inference_steps": params["steps"],
            "width": params["width"],
            "height": params["height"],
            "generator": generator,
        }

        if plan.pipeline_class == "flux-kontext":
            # Kontext takes a single source image and calls its guidance knob
            # `guidance_scale`; it has no negative prompt and no multi-image conditioning,
            # so the reference images Qwen accepts have nowhere to go here.
            # https://huggingface.co/black-forest-labs/FLUX.1-Kontext-dev
            result = pipeline(image=source, guidance_scale=params["cfg"], **common).images[0]
        elif plan.pipeline_class == "flux":
            # Plain FluxPipeline is text-to-image: it has no `image` argument, so an
            # instruction edit cannot be expressed at all. Passing one raises a TypeError
            # that says nothing useful in a comparison, so this generates from the
            # instruction alone and lets the *image* make the point — the result is a
            # competent picture of somebody else, which is exactly why a text-to-image
            # model cannot produce identity-preserving training data (spec FR-015).
            result = pipeline(guidance_scale=params["cfg"], **common).images[0]
        else:
            result = pipeline(
                image=[source, *reference_images],
                negative_prompt=params["negative"] or None,
                # Qwen calls its CFG knob `true_cfg_scale`; > 1 with a negative prompt is
                # what actually enables classifier-free guidance.
                true_cfg_scale=params["cfg"],
                **common,
            ).images[0]
        params["encode_s"] = round(encode_seconds.pop(), 3) if encode_seconds else None
        return crop_to_requested_size(result, params["width"], params["height"])

    # Reported with each result, because the worker logs that would show which path a
    # cold load took are console-only.
    editor.weights_source = "runpod-cache" if snapshot else "hub"
    _EDITORS[model] = editor
    return editor


def _time_prompt_encoding(pipeline) -> list:
    """Wrap the pipeline's prompt encoder so a job reports how long encoding took.

    The text encoder lives on the host and streams to the card per call, and with true CFG
    it runs twice per image. That time sits inside `infer_s` and does not shrink with the
    output size, so it has to be measured on its own to know what a faster setting saves.
    """
    encode = getattr(pipeline, "encode_prompt", None)
    if encode is None:
        return []
    seconds: list[float] = []

    def timed(*args, **kwargs):
        started = time.monotonic()
        try:
            return encode(*args, **kwargs)
        finally:
            elapsed = time.monotonic() - started
            seconds.append(seconds.pop() + elapsed if seconds else elapsed)

    pipeline.encode_prompt = timed
    return seconds


def _evict_editors() -> None:
    if not _EDITORS:
        return
    _EDITORS.clear()
    import gc

    gc.collect()
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except ImportError:
        pass


def handler(job: dict, *, editor_factory=build_editor, session=None) -> dict:
    session = session or requests.Session()
    job_input = job.get("input") or {}
    reporter = ProgressReporter.from_input(job_input, job.get("id"), session=session)
    return run_guarded(
        lambda: _edit_batch(job, editor_factory, session, reporter)
        if isinstance(job_input.get("items"), list)
        else _edit(job, editor_factory, session, reporter),
        fallback_code="inference_failed",
        reporter=reporter,
    )


def _edit_batch(job: dict, editor_factory, session, progress: ProgressReporter) -> dict:
    """Run initial expansion serially. One bad source must not discard completed items."""
    items = job.get("input", {}).get("items", [])
    if not items:
        raise InputError("items must be a non-empty list")
    results = []
    total = len(items)
    for index, item_input in enumerate(items):
        item_id = item_input.get("item_id")
        try:
            result = _edit(
                {"id": job.get("id"), "input": item_input},
                editor_factory,
                session,
                progress,
            )
            results.append({"item_id": item_id, **result})
        except Exception as error:
            results.append(
                {
                    "item_id": item_id,
                    "error": {"code": "item_failed", "message": str(error)},
                }
            )
        progress.post("batch", metrics={"completed": index + 1, "total": total})
    return {
        "items": results,
        "completed": sum(1 for result in results if result.get("pathname")),
        "total": total,
    }


def _edit(job: dict, editor_factory, session, progress: ProgressReporter) -> dict:
    job_id = job.get("id")
    job_input = job.get("input") or {}
    progress.post(
        "start",
        metrics={"image": os.environ.get("RUNPOD_ENDPOINT_ID", ""), "rev": REV},
    )
    params = parse_input(job_input)
    params["seed"] = draw_seed(params["seed"])
    target = UploadTarget.from_input(job_input.get("upload"))

    with tempfile.TemporaryDirectory() as workdir:
        source_path = Path(workdir) / "source"
        progress.post("download")
        download_to_path(
            params["source_image_url"], source_path, session=session, max_bytes=MAX_SOURCE_BYTES
        )

        # "load" opens the phase; the factory then posts a `load:<component>` per step,
        # so a worker killed mid-load still names the component it died in.
        progress.post("load")
        load_started = time.monotonic()
        editor = editor_factory(params["model"], progress)
        load_s = time.monotonic() - load_started

        progress.post("infer", step=0, total=params["steps"])
        infer_started = time.monotonic()
        _reset_peak_memory()
        image = editor(str(source_path), params)
        infer_s = time.monotonic() - infer_started
        progress.post("infer", step=params["steps"], total=params["steps"],
                      metrics=_peak_memory_metrics())

        output_path = Path(workdir) / "output.png"
        image.save(str(output_path))

        progress.post("upload")
        name = params["output_name"] or f"{job_id or params['seed']}.png"
        pathname = BlobUploader(target, session=session, api_url=target.api_url).upload_file(
            output_path, name
        )

    return {
        "pathname": pathname,
        "seed": params["seed"],
        "width": params["width"],
        "height": params["height"],
        "weights_source": getattr(editor, "weights_source", None),
        "timings": {
            "load_s": round(load_s, 3),
            "infer_s": round(infer_s, 3),
            "encode_s": params.pop("encode_s", None),
        },
        "params": params,
    }


if __name__ == "__main__":
    import runpod

    init_sentry()
    runpod.serverless.start({"handler": handler})
