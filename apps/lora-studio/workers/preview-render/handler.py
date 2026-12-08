"""RunPod serverless worker: a batch of t2i previews for one trained LoRA.

The Preview tab renders the same prompt at several LoRA weights, so the batch arrives
as one job: the pipeline and the LoRA load once and every render reuses them. Torch and
diffusers are imported inside the load steps, keeping the handler, its load plan and its
tests importable without a GPU.
"""

from __future__ import annotations

import os
import sys
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path

# The shared package sits beside the worker in the repo and at /common in the image.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "common"))

import requests
from lorastudio_common import (
    BlobUploader,
    DownloadError,
    InputError,
    ProgressReporter,
    UploadTarget,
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
from lorastudio_common.model_cache import KEEP_CHECKPOINTS, KEEP_LORAS, cached_download, url_key

# Baked in at image build (see Dockerfile ARG/ENV GIT_SHA) so a job's progress trail
# names exactly which image revision served it.
REV = os.environ.get("GIT_SHA", "dev")
FAMILIES = ("sdxl", "flux", "krea")
# FLUX.1-Krea-dev is FLUX.1-dev's architecture and weight set with different training, so
# every figure and every branch below treats the two identically. Naming them here keeps
# that fact in one place instead of in a `== "flux" or == "krea"` at each branch.
FLUX_FAMILIES = ("flux", "krea")
# FLUX is a flow-matching model — its scheduler is not interchangeable the way the
# SDXL ones are, so the contract exposes exactly what each family can honour.
SAMPLERS = {
    "sdxl": ("euler", "euler_a", "dpmpp_2m", "dpmpp_2m_karras", "ddim"),
    "flux": ("flowmatch",),
    "krea": ("flowmatch",),
}
DEFAULT_SAMPLER = {"sdxl": "dpmpp_2m_karras", "flux": "flowmatch", "krea": "flowmatch"}
DEFAULT_CFG = {"sdxl": 7.0, "flux": 3.5, "krea": 3.5}
DEFAULT_STEPS = {"sdxl": 30, "flux": 28, "krea": 28}
MAX_RENDERS_PER_JOB = 12
MAX_LORA_BYTES = 2 * 1024 * 1024 * 1024
MAX_CHECKPOINT_BYTES = 32 * 1024 * 1024 * 1024
LORA_ADAPTER_NAME = "preview"

_PIPELINES: dict[tuple[str, str], object] = {}

# --- load plan -------------------------------------------------------------------
#
# FLUX has the same shape of hazard as Qwen-Image-Edit: a transformer far too large to
# sit in host RAM alongside everything else. Weights per family, from the reference
# repos' own safetensors blob sizes (read 2026-07-27):
#   FLUX.1-dev / FLUX.1-Krea-dev — transformer 23.8 (3 shards, largest 10.0),
#     text_encoder_2 9.5, text_encoder 0.25, vae 0.17  → 33.7 GB
#   SDXL 1.0 — ~7 GB all in
# https://huggingface.co/api/models/black-forest-labs/FLUX.1-dev?blobs=true
FAMILY_WEIGHTS_GB = {"sdxl": 7.0, "flux": 33.7, "krea": 33.7}
FAMILY_LARGEST_SHARD_GB = {"sdxl": 7.0, "flux": 10.0, "krea": 10.0}
# FLUX's T5 — the one component big enough to be worth moving off the card, and the only
# one that can be moved for free: diffusers' `FluxLoraLoaderMixin` never touches
# `text_encoder_2` (no reference to it in the whole mixin), so parking it cannot break
# LoRA loading. CLIP at 0.25 GB and the VAE at 0.17 GB are not worth the round trip.
FLUX_T5_GB = 9.5
# What to assume when the driver cannot be asked (no CUDA, as on a laptop running the
# tests). Only reached off-GPU, where nothing is loaded anyway — a running worker reads
# its own card, which is the point of `read_device_capacity`.
FALLBACK_VRAM_GIB = 44.4
# The headroom the sibling qwen-image-edit worker had to learn the hard way — see its
# `plan_load` for the derivation from a live "Tried to allocate 5.06 GiB ... 5.96 GiB
# reserved but unallocated" failure. Almost certainly pessimistic for SDXL, whose UNet is
# a fraction of that transformer, but lowering it widens no GPU pool, so it stays
# conservative until a job reports a peak that justifies otherwise.
ACTIVATION_HEADROOM_GIB = 11.0


def _gb_to_gib(gigabytes: float) -> float:
    """Hugging Face reports blob sizes in decimal GB; a card's capacity is GiB. Budgeting
    one against the other overstates residency by 7.4% — a whole card class at FLUX's
    size."""
    return gigabytes * 1e9 / 1024**3


@dataclass(frozen=True)
class DeviceCapacity:
    """What card this worker actually landed on.

    Read per job rather than assumed. A hardcoded 44.4 GiB is right for exactly one class
    of card and silently wrong for every other, which is what stopped any smaller card
    from being added to the endpoint's pool no matter what the measurement said.
    """

    name: str
    total_vram_gib: float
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
            return DeviceCapacity("cpu", FALLBACK_VRAM_GIB, None)
        _free, total_bytes = torch.cuda.mem_get_info()
        major, minor = torch.cuda.get_device_capability()
        return DeviceCapacity(
            name=torch.cuda.get_device_name(),
            total_vram_gib=round(total_bytes / 1024**3, 2),
            compute_capability=float(f"{major}.{minor}"),
        )
    except Exception:
        return DeviceCapacity("unknown", FALLBACK_VRAM_GIB, None)


@dataclass(frozen=True)
class LoadPlan:
    """How to load a base checkpoint, and what that is expected to cost."""

    family: str
    checkpoint: str
    is_local: bool
    device_map: str | None
    park_text_encoder_2: bool
    resident_vram_gib: float
    inference_headroom_gib: float
    fits_inference: bool
    # What this family needs on this load path to run on the card at all: residency plus
    # the activation reserve. `fits_inference` cannot answer that — it is measured against
    # whatever card the plan was handed, so it reads true on a card far too small.
    required_vram_gib: float
    # Host RAM stays in decimal GB, because that is the unit the blobs are measured in and
    # nothing budgets it against a card.
    host_ram_peak_gb: float
    # The card this plan was sized against, so a progress trail names it rather than
    # leaving it to be inferred.
    device_name: str = "unknown"
    device_vram_gib: float = FALLBACK_VRAM_GIB
    device_compute_capability: float | None = None


def plan_load(family: str, checkpoint: str, is_local: bool,
              *, vram_gib: float, device: DeviceCapacity | None = None) -> LoadPlan:
    """Choose the placement strategy for one base checkpoint.

    `vram_gib` is required. It used to default to a hardcoded 44.4, which is the driver
    figure for one class of card and wrong for every other — so no smaller card could be
    added to the endpoint's pool safely regardless of what a measurement showed. The
    caller reads it from the device (`read_device_capacity`).

    A repo load can be placed as it reads: diffusers documents `device_map="cuda"` for
    pipelines ("places pipeline on a supported accelerator device"), and sharded
    checkpoints are read a shard at a time, so host RAM peaks at roughly one shard
    instead of the whole 33.7 GB FLUX set.
    https://huggingface.co/docs/diffusers/v0.39.0/en/using-diffusers/loading
    https://huggingface.co/docs/diffusers/v0.39.0/en/optimization/memory

    **Why FLUX parks its T5.** Fully resident it needs 42.39 GiB — 31.39 of weights plus
    the activation reserve — which only the 48 GB class clears. Moving the 9.5 GB T5 to
    the host takes that to 33.54 GiB and brings the 40 GiB class into reach, so parking is
    what widens the pool by a card class. The T5 is also the only component that can be
    moved for free: diffusers' `FluxLoraLoaderMixin` never touches `text_encoder_2`, so
    parking it cannot break LoRA loading. SDXL at 6.52 GiB was never close and is left
    alone.

    `from_single_file` (the `base_checkpoint.url` escape hatch) has no documented
    `device_map`, so that path keeps the plain `.to("cuda")` it has always used. It is
    only reachable for a checkpoint we have not baked, and is a single unsharded file:
    its whole weight set lands in host RAM either way, and its T5 cannot be parked.
    """
    weights_gb = FAMILY_WEIGHTS_GB[family]
    # Only a baked repo load can hand a component to `from_pretrained`; a single file is
    # one blob and cannot be taken apart.
    park = family in FLUX_FAMILIES and not is_local
    resident_gib = round(_gb_to_gib(weights_gb - (FLUX_T5_GB if park else 0.0)), 2)
    return LoadPlan(
        family=family,
        checkpoint=checkpoint,
        is_local=is_local,
        device_map=None if is_local else "cuda",
        park_text_encoder_2=park,
        resident_vram_gib=resident_gib,
        inference_headroom_gib=round(vram_gib - resident_gib, 2),
        fits_inference=vram_gib - resident_gib >= ACTIVATION_HEADROOM_GIB,
        required_vram_gib=round(resident_gib + ACTIVATION_HEADROOM_GIB, 2),
        host_ram_peak_gb=round(
            (weights_gb if is_local else FAMILY_LARGEST_SHARD_GB[family])
            + (FLUX_T5_GB if park else 0.0),
            2,
        ),
        device_name=device.name if device else "unknown",
        device_vram_gib=vram_gib,
        device_compute_capability=device.compute_capability if device else None,
    )


def check_device_can_run(plan: LoadPlan, device: DeviceCapacity) -> None:
    """Refuse a card that cannot serve this plan, before a single weight is fetched.

    The refusal is an `InputError`, so it comes back as a *successful* job carrying an
    error rather than raising: RunPod retries a genuine failure, and retrying on a card
    that cannot run the plan burns a second rental to fail the same way.

    Sized per family and per load path, so a preview is only ever refused for its own
    requirement — an SDXL job is not turned away from a card that holds SDXL because a
    FLUX job would not fit there.
    """
    if not device.is_real_gpu:
        return
    if device.total_vram_gib >= plan.required_vram_gib:
        return

    shortfall = round(plan.required_vram_gib - device.total_vram_gib, 2)
    message = (
        f"{plan.family} needs {plan.required_vram_gib} GiB "
        f"({plan.resident_vram_gib} resident + {ACTIVATION_HEADROOM_GIB} activation); "
        f"{device.name} has {device.total_vram_gib} GiB — {shortfall} GiB short."
    )
    if plan.is_local and plan.family in FLUX_FAMILIES:
        message += (
            " A checkpoint supplied by URL is one blob and cannot park its text encoder;"
            " the same model as an hf_repo needs less."
        )
    raise InputError(message)


def _reset_peak_memory() -> None:
    """Zero the allocator's high-water marks so the next reading is this job's alone."""
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.reset_peak_memory_stats()
    except Exception:
        pass


def _peak_memory_metrics() -> dict:
    """What rendering actually cost, which is the number `ACTIVATION_HEADROOM_GIB` guesses.

    The 11 GiB reserve came from one Qwen-Image-Edit OOM at 1024x1024 and is likely
    pessimistic for SDXL. `reserved - allocated` is the fragmented half of it; near zero
    means `PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True` is doing its job and the
    reserve can come down. Nothing gates on this — it is the evidence for a later
    decision. Off-GPU the keys are absent rather than zero, so a missing measurement is
    distinguishable from a measured one.
    https://docs.pytorch.org/docs/stable/notes/cuda.html#memory-management
    """
    try:
        import torch

        if not torch.cuda.is_available():
            return {}
        allocated = torch.cuda.max_memory_allocated() / 1024**3
        reserved = torch.cuda.max_memory_reserved() / 1024**3
        return {
            "peak_allocated_gib": round(allocated, 2),
            "peak_reserved_gib": round(reserved, 2),
            "fragmentation_gib": round(reserved - allocated, 2),
        }
    except Exception:
        return {}


def parse_input(job_input: dict) -> dict:
    require_dict(job_input, "input")
    family = require_choice(job_input, "family", FAMILIES)
    renders = job_input.get("renders")
    if not isinstance(renders, list) or not renders:
        raise InputError("renders must be a non-empty array")
    if len(renders) > MAX_RENDERS_PER_JOB:
        raise InputError(f"renders must contain at most {MAX_RENDERS_PER_JOB} entries")
    return {
        "family": family,
        "base_checkpoint": parse_checkpoint(job_input.get("base_checkpoint")),
        "lora_url": require_url(job_input, "lora_url"),
        "renders": [parse_render(entry, family, index) for index, entry in enumerate(renders)],
    }


def parse_checkpoint(payload: object) -> dict:
    require_dict(payload, "base_checkpoint")
    checkpoint = {"id": require_str(payload, "id", max_length=200)}
    if payload.get("hf_repo"):
        checkpoint["hf_repo"] = require_str(payload, "hf_repo", max_length=200)
    elif payload.get("url"):
        checkpoint["url"] = require_url(payload, "url")
    else:
        raise InputError("base_checkpoint requires either 'hf_repo' or 'url'")
    return checkpoint


def parse_render(payload: object, family: str, index: int) -> dict:
    try:
        require_dict(payload, f"renders[{index}]")
        width = require_int(payload, "width", minimum=256, maximum=2048, default=1024)
        height = require_int(payload, "height", minimum=256, maximum=2048, default=1024)
        for name, value in (("width", width), ("height", height)):
            if value % 8:
                raise InputError(f"{name} must be a multiple of 8")
        return {
            "prompt": require_str(payload, "prompt"),
            "negative": optional_str(payload, "negative", "") or "",
            "lora_weight": require_float(payload, "lora_weight", minimum=0.0, maximum=2.0,
                                         default=1.0),
            "seed": require_seed(payload),
            "cfg": require_float(payload, "cfg", minimum=0.0, maximum=20.0,
                                 default=DEFAULT_CFG[family]),
            "steps": require_int(payload, "steps", minimum=1, maximum=100,
                                 default=DEFAULT_STEPS[family]),
            "sampler": require_choice(payload, "sampler", SAMPLERS[family],
                                      default=DEFAULT_SAMPLER[family]),
            "width": width,
            "height": height,
        }
    except InputError as exc:
        raise InputError(f"renders[{index}]: {exc}") from exc


# Separate steps so a worker killed during load says which: the parked text encoder, the
# base checkpoint (tens of GB), or the LoRA (megabytes, but the first thing to touch
# peft). Unlike qwen-image-edit the checkpoint is not taken apart component by
# component — the pipeline-level `device_map` already keeps host RAM to one shard, so
# only the component being moved off the card is loaded by hand.
BASE_LOAD_STEPS = ("pipeline", "lora")


def load_steps(plan: LoadPlan) -> tuple[str, ...]:
    """The steps this plan will run. FLUX loads its T5 itself so it can park it; SDXL
    has nothing worth parking, and posting a phase for a step it never runs would point
    a future post-mortem at the wrong component."""
    if plan.park_text_encoder_2:
        return ("text_encoder_2", *BASE_LOAD_STEPS)
    return BASE_LOAD_STEPS


# What the Hub answers with when a repo exists but this token may not have it, as opposed
# to a network fault or a typo in the repo id.
_ACCESS_REFUSED_STATUS = (401, 403)


def access_refusal_message(exc: BaseException, checkpoint: str) -> str | None:
    """Phrase a gated-repo refusal, or return None if this is some other failure.

    Both FLUX checkpoints are gated, so a token that has not accepted their licence fails
    here rather than at submit — and it fails identically to a CUDA fault unless it is
    named. Without this the job comes back as the handler's generic fallback, which sends
    an operator looking at the GPU instead of at the token (spec 008, FR-019).

    Classified by HTTP status rather than by `except GatedRepoError`: `huggingface_hub` is
    a runtime dependency the test environment does not install, so importing its error
    types here would put this branch beyond the reach of the tests that prove it — which
    is the one place its logic actually needs proving.
    """
    status = getattr(getattr(exc, "response", None), "status_code", None)
    if status not in _ACCESS_REFUSED_STATUS:
        return None
    return (
        f"{checkpoint} refused access (HTTP {status}) — the template's HF_TOKEN is missing, "
        f"or has not accepted the licence for this gated repository"
    )


def assemble(plan: LoadPlan, lora_path: str, progress, loaders: dict):
    """Run the loaders in `load_steps` order, posting `load:<step>` before each one.

    Sequencing kept out of the CUDA-only loaders so the phase trail is testable
    without a GPU.
    """
    parts: dict[str, object] = {}
    for step in load_steps(plan):
        progress.post(f"load:{step}", metrics=_plan_metrics(plan))
        try:
            parts[step] = loaders[step](plan, lora_path, parts)
        except Exception as exc:
            refusal = access_refusal_message(exc, plan.checkpoint)
            if refusal is None:
                raise
            # `download_failed` rather than the render fallback: nothing was rendered, and
            # the cause is a credential the operator can fix.
            raise DownloadError(refusal) from exc
    return parts["lora"]


def _plan_metrics(plan: LoadPlan) -> dict:
    """Ride along with every load post so the plan a worker actually chose, and the card
    it was sized against, are visible in the job's progress trail.

    `required_vram_gib` against `device_vram_gib` is the pair that answers whether the job
    could run at all. `vram_gb` and `headroom_gb` keep their names for continuity with
    trails already stored, though both now carry GiB.
    """
    return {
        "vram_gb": plan.resident_vram_gib,
        "headroom_gb": plan.inference_headroom_gib,
        "fits_inference": plan.fits_inference,
        "parked_text_encoder_2": plan.park_text_encoder_2,
        "device_name": plan.device_name,
        "device_vram_gib": plan.device_vram_gib,
        "device_compute_capability": plan.device_compute_capability,
        "required_vram_gib": plan.required_vram_gib,
    }


def _load_text_encoder_2(plan: LoadPlan, lora_path: str, parts: dict):
    """FLUX's T5, parked on the host so the transformer keeps the card to itself.

    Skipped on a warm worker: the cached pipeline already holds a parked encoder, and
    loading a second one would put another 9.5 GB in host RAM for nothing.
    """
    if (plan.family, plan.checkpoint) in _PIPELINES:
        return None
    import torch
    from transformers import T5EncoderModel

    # `FluxPipeline.__init__` types this component as `T5EncoderModel`. No `device_map`,
    # so it loads to the CPU and stays there. `dtype=` is the transformers v5 spelling.
    text_encoder_2 = T5EncoderModel.from_pretrained(
        plan.checkpoint, subfolder="text_encoder_2", dtype=torch.bfloat16
    )
    _park_on_host(text_encoder_2)
    return text_encoder_2


def _park_on_host(text_encoder) -> None:
    """Keep a text encoder's weights on the CPU, streaming blocks to the GPU only while
    it runs. See the twin in qwen-image-edit's handler for the full reasoning; in short,
    group offloading rather than a bare CPU module because
    `DiffusionPipeline._execution_device` consults group-onload devices first and would
    otherwise be dragged down to the CPU, and because `apply_group_offloading` is what
    the memory guide documents for a pipeline's transformers text encoder.
    https://huggingface.co/docs/diffusers/v0.39.0/en/optimization/memory
    """
    import torch
    from diffusers.hooks import apply_group_offloading

    apply_group_offloading(
        text_encoder,
        onload_device=torch.device("cuda"),
        offload_device=torch.device("cpu"),
        offload_type="block_level",
        num_blocks_per_group=2,
    )


def _load_pipeline(plan: LoadPlan, lora_path: str, parts: dict):
    key = (plan.family, plan.checkpoint)
    cached = _PIPELINES.get(key)
    if cached is not None:
        # The pipeline is reused across jobs, so drop the previous job's LoRA first.
        cached.unload_lora_weights()
        return cached
    import torch

    # One pipeline at a time: a card sized for one checkpoint cannot hold a second, so the
    # previous one is released before the next is built.
    _PIPELINES.clear()
    if torch.cuda.is_available():
        torch.cuda.empty_cache()
    loaded = _construct_pipeline(plan, torch, parts.get("text_encoder_2"))
    # A downloaded checkpoint now sits at a stable cache path, so it is kept like a repo.
    _PIPELINES[key] = loaded
    return loaded


def _load_lora(plan: LoadPlan, lora_path: str, parts: dict):
    pipeline = parts["pipeline"]
    pipeline.load_lora_weights(lora_path, adapter_name=LORA_ADAPTER_NAME)
    return pipeline


CUDA_LOADERS = {
    "text_encoder_2": _load_text_encoder_2,
    "pipeline": _load_pipeline,
    "lora": _load_lora,
}


def build_renderer(family: str, checkpoint: str, is_local: bool, lora_path: str, progress,
                   *, loaders: dict | None = None):
    """Return `renderer(params) -> PIL.Image` with the LoRA loaded and swappable."""
    # Ask the driver what it landed on before planning against it, and refuse a card that
    # cannot hold this family's plan before any weight is fetched.
    device = read_device_capacity()
    plan = plan_load(family, checkpoint, is_local,
                     vram_gib=device.total_vram_gib, device=device)
    check_device_can_run(plan, device)
    pipeline = assemble(plan, lora_path, progress, loaders or CUDA_LOADERS)
    # Captured before any swap: each scheduler's own config is a lossy base for the next.
    scheduler_config = pipeline.scheduler.config

    def renderer(params: dict):
        # Imported here, not at build time, so `build_renderer` itself can be exercised
        # with fake loaders on a machine with no torch. After the first render this
        # costs a `sys.modules` lookup.
        import torch

        if family == "sdxl":
            pipeline.scheduler = _sdxl_scheduler(params["sampler"], scheduler_config)
        pipeline.set_adapters([LORA_ADAPTER_NAME], adapter_weights=[params["lora_weight"]])
        generator = torch.Generator(device="cuda").manual_seed(params["seed"])
        call = {
            "prompt": params["prompt"],
            "num_inference_steps": params["steps"],
            "guidance_scale": params["cfg"],
            "width": params["width"],
            "height": params["height"],
            "generator": generator,
        }
        # FluxPipeline has no negative prompt on the dev/Krea checkpoints.
        if family == "sdxl":
            call["negative_prompt"] = params["negative"] or None
        return pipeline(**call).images[0]

    return renderer


def _construct_pipeline(plan: LoadPlan, torch, text_encoder_2=None):
    from diffusers import FluxPipeline, StableDiffusionXLPipeline

    pipeline_class = StableDiffusionXLPipeline if plan.family == "sdxl" else FluxPipeline
    dtype = torch.float16 if plan.family == "sdxl" else torch.bfloat16
    if plan.device_map is None:
        return pipeline_class.from_single_file(plan.checkpoint, torch_dtype=dtype).to("cuda")
    # Placed as it loads. No `.to("cuda")` afterwards: moving a device-mapped pipeline
    # needs `reset_device_map()` first.
    # https://huggingface.co/docs/diffusers/v0.39.0/en/using-diffusers/loading
    kwargs = {"torch_dtype": dtype, "device_map": plan.device_map}
    if text_encoder_2 is not None:
        # A component passed in is taken as-is — `from_pretrained` assigns it straight
        # from `passed_class_obj` and never applies the device map or a `.to()` to it —
        # so the parked encoder stays parked while the rest of the pipeline is placed
        # on the card.
        kwargs["text_encoder_2"] = text_encoder_2
    return pipeline_class.from_pretrained(plan.checkpoint, **kwargs)


def _sdxl_scheduler(sampler: str, config):
    from diffusers import (
        DDIMScheduler,
        DPMSolverMultistepScheduler,
        EulerAncestralDiscreteScheduler,
        EulerDiscreteScheduler,
    )

    if sampler == "euler":
        return EulerDiscreteScheduler.from_config(config)
    if sampler == "euler_a":
        return EulerAncestralDiscreteScheduler.from_config(config)
    if sampler == "ddim":
        return DDIMScheduler.from_config(config)
    return DPMSolverMultistepScheduler.from_config(
        config, use_karras_sigmas=sampler == "dpmpp_2m_karras"
    )


def handler(job: dict, *, renderer_factory=build_renderer, session=None) -> dict:
    session = session or requests.Session()
    job_input = job.get("input") or {}
    reporter = ProgressReporter.from_input(job_input, job.get("id"), session=session)
    return run_guarded(
        lambda: _render_batch(job, renderer_factory, session, reporter),
        fallback_code="render_failed",
        reporter=reporter,
    )


def _render_batch(job: dict, renderer_factory, session, progress: ProgressReporter) -> dict:
    job_id = job.get("id")
    job_input = job.get("input") or {}
    progress.post(
        "start",
        metrics={"image": os.environ.get("RUNPOD_ENDPOINT_ID", ""), "rev": REV},
    )
    params = parse_input(job_input)
    target = UploadTarget.from_input(job_input.get("upload"))
    uploader = BlobUploader(target, session=session, api_url=target.api_url)
    total = len(params["renders"])

    with tempfile.TemporaryDirectory() as workdir:
        progress.post("download")
        lora_path = cached_download(
            params["lora_url"], url_key(params["lora_url"]), kind="loras", keep=KEEP_LORAS,
            session=session, max_bytes=MAX_LORA_BYTES,
        )
        checkpoint, is_local = _resolve_checkpoint(params["base_checkpoint"], session)

        # "load" opens the phase; the factory then posts a `load:<step>` per step, so a
        # worker killed mid-load still names the step it died in.
        progress.post("load")
        load_started = time.monotonic()
        renderer = renderer_factory(
            params["family"], checkpoint, is_local, str(lora_path), progress
        )
        load_s = time.monotonic() - load_started

        renders = []
        render_started = time.monotonic()
        _reset_peak_memory()
        for index, render in enumerate(params["renders"], start=1):
            render["seed"] = draw_seed(render["seed"])
            progress.post("render", step=index, total=total)
            image = renderer(render)
            image_path = Path(workdir) / f"render_{index:02d}.png"
            image.save(str(image_path))
            pathname = uploader.upload_file(
                image_path, f"{job_id or 'preview'}_{index:02d}.png"
            )
            renders.append(
                {
                    "pathname": pathname,
                    "seed": render["seed"],
                    "lora_weight": render["lora_weight"],
                }
            )
        render_s = time.monotonic() - render_started
        # A closing post on the same phase, carrying what the batch actually peaked at —
        # the evidence that decides whether the activation reserve is right.
        progress.post("render", step=total, total=total, metrics=_peak_memory_metrics())

    return {
        "renders": renders,
        "timings": {"load_s": round(load_s, 3), "render_s": round(render_s, 3)},
        "params": params,
    }


def _resolve_checkpoint(checkpoint: dict, session) -> tuple[str, bool]:
    """An `hf_repo` loads through Hugging Face's own cache; a `url` (a Civitai file) is
    downloaded once per worker into the model cache, keyed by the catalogue id."""
    if "hf_repo" in checkpoint:
        return checkpoint["hf_repo"], False
    local = cached_download(
        checkpoint["url"], checkpoint["id"], kind="checkpoints", keep=KEEP_CHECKPOINTS,
        session=session, max_bytes=MAX_CHECKPOINT_BYTES,
    )
    return str(local), True


if __name__ == "__main__":
    import runpod

    init_sentry()
    runpod.serverless.start({"handler": handler})
