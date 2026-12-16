"""RunPod serverless worker: train one LoRA with ostris/ai-toolkit.

One job trains one target checkpoint. The handler unpacks the backend's dataset zip,
translates the contract's parameters into an ai-toolkit job config (`build_config`),
runs the trainer as a subprocess, follows its output for per-epoch progress, and
uploads every checkpoint the run saved.

ai-toolkit is driven through its CLI rather than imported: `run.py` sets torch and
HF-hub environment before importing torch, and a subprocess keeps that (and every
GPU dependency) out of this module — so the handler and its tests import without CUDA.
"""

from __future__ import annotations

import math
import os
import re
import subprocess
import sys
import tempfile
import time
from collections import deque
from pathlib import Path

# The shared package sits beside the worker in the repo and at /common in the image.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "common"))

import requests
import yaml
from lorastudio_common import (
    BlobUploader,
    InputError,
    ProgressReporter,
    UploadTarget,
    download_to_path,
    draw_seed,
    extract_dataset_zip,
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
from lorastudio_common.model_cache import KEEP_CHECKPOINTS, cached_download

# Baked in at image build (see Dockerfile ARG/ENV GIT_SHA) so a job's progress trail
# names exactly which image revision served it.
REV = os.environ.get("GIT_SHA", "dev")
AI_TOOLKIT_DIR = Path(os.environ.get("AI_TOOLKIT_DIR", "/ai-toolkit"))
FAMILIES = ("sdxl", "flux", "krea")
OPTIMIZERS = ("adamw", "adamw8bit", "adafactor", "prodigy", "lion", "lion8bit")
SCHEDULERS = ("constant", "constant_with_warmup", "cosine", "cosine_with_restarts", "linear")
PRECISIONS = ("bf16", "fp16", "fp32")
MAX_DATASET_BYTES = 4 * 1024 * 1024 * 1024
MAX_CHECKPOINT_BYTES = 32 * 1024 * 1024 * 1024
OUTPUT_NAME_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")

# Family defaults are materially different (SDXL is a UNet on epsilon prediction, FLUX a
# flow-matching DiT), so an unspecified parameter resolves per family, never globally.
FAMILY_DEFAULTS = {
    "sdxl": {
        "epochs": 10,
        "repeats": 10,
        "lr": 1e-4,
        "network_dim": 32,
        "alpha": 16,
        "resolution": 1024,
        "batch_size": 1,
        "scheduler": "constant",
        "optimizer": "adamw8bit",
        "precision": "bf16",
        "save_every": 2,
    },
    "flux": {
        "epochs": 10,
        "repeats": 10,
        "lr": 1e-4,
        "network_dim": 16,
        "alpha": 16,
        "resolution": 1024,
        "batch_size": 1,
        "scheduler": "constant",
        "optimizer": "adamw8bit",
        "precision": "bf16",
        "save_every": 2,
    },
}
# ai-toolkit names the architecture and the noise schedule separately; both are fixed by
# the family, not by the user.
FAMILY_ARCH = {
    "sdxl": {"arch": "sdxl", "is_xl": True},
    "flux": {"arch": "flux", "is_flux": True, "quantize": True},
}
FAMILY_NOISE_SCHEDULER = {"sdxl": "ddpm", "flux": "flowmatch"}
FAMILY_SAMPLE = {
    "sdxl": {"sampler": "ddpm", "guidance_scale": 7.0},
    "flux": {"sampler": "flowmatch", "guidance_scale": 4.0},
}
# krea is black-forest-labs/FLUX.1-Krea-dev — the same flow-matching DiT as flux, trained
# identically. Its entries alias flux's so a change to the flux recipe cannot leave krea
# behind on a stale copy.
FAMILY_DEFAULTS["krea"] = FAMILY_DEFAULTS["flux"]
FAMILY_ARCH["krea"] = FAMILY_ARCH["flux"]
FAMILY_NOISE_SCHEDULER["krea"] = FAMILY_NOISE_SCHEDULER["flux"]
FAMILY_SAMPLE["krea"] = FAMILY_SAMPLE["flux"]

_STEP_PATTERN = re.compile(r"(\d+)/(\d+)")
_LOSS_PATTERN = re.compile(r"loss:\s*([0-9.]+(?:[eE][+-]?\d+)?)")
_CHECKPOINT_STEP_PATTERN = re.compile(r"_(\d{9})\.safetensors$")


class TrainingError(Exception):
    """ai-toolkit exited non-zero."""


def parse_input(job_input: dict) -> dict:
    require_dict(job_input, "input")
    family = require_choice(job_input, "family", FAMILIES)
    output_name = require_str(job_input, "output_name", max_length=80)
    if not OUTPUT_NAME_PATTERN.match(output_name):
        raise InputError("output_name must be filename-safe: letters, digits, . _ -")
    return {
        "dataset_zip_url": require_url(job_input, "dataset_zip_url"),
        "family": family,
        "base_checkpoint": parse_checkpoint(job_input.get("base_checkpoint")),
        "trigger_word": require_str(job_input, "trigger_word", max_length=100),
        "output_name": output_name,
        "seed": require_seed(job_input),
        "params": parse_params(job_input.get("params") or {}, family),
        "final_samples": parse_final_samples(job_input.get("final_samples")),
        "samples_every_checkpoint": bool(
            isinstance(job_input.get("final_samples"), dict)
            and job_input["final_samples"].get("every_checkpoint") is True
        ),
    }


# Two prompts at three weights is the post-training test; the cap leaves room for a
# retrain's replayed prompts without letting one job render without bound.
MAX_FINAL_SAMPLES = 12


def parse_final_samples(payload: object) -> list[dict] | None:
    """Test images rendered on this worker once training ends, each with its own prompt,
    LoRA weight, seed and size, so the post-training test is ready the moment the run is
    and needs no second worker. Optional: absent, nothing extra is rendered."""
    if payload is None:
        return None
    require_dict(payload, "final_samples")
    renders = payload.get("renders")
    if not isinstance(renders, list) or not 1 <= len(renders) <= MAX_FINAL_SAMPLES:
        raise InputError(f"final_samples.renders must hold 1 to {MAX_FINAL_SAMPLES} renders")
    parsed = []
    for render in renders:
        require_dict(render, "final_samples.renders[]")
        parsed.append({
            "prompt": require_str(render, "prompt", max_length=1000),
            "lora_weight": require_float(render, "lora_weight", minimum=0.0, maximum=2.0),
            "seed": require_seed(render),
            "width": require_int(render, "width", minimum=256, maximum=2048, default=None)
            if render.get("width") is not None else None,
            "height": require_int(render, "height", minimum=256, maximum=2048, default=None)
            if render.get("height") is not None else None,
        })
    return parsed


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


def parse_params(payload: object, family: str) -> dict:
    require_dict(payload, "params")
    defaults = FAMILY_DEFAULTS[family]
    params = {
        "epochs": require_int(payload, "epochs", minimum=1, maximum=200,
                              default=defaults["epochs"]),
        "repeats": require_int(payload, "repeats", minimum=1, maximum=100,
                               default=defaults["repeats"]),
        "lr": require_float(payload, "lr", minimum=1e-7, maximum=1e-2, default=defaults["lr"]),
        "network_dim": require_int(payload, "network_dim", minimum=1, maximum=256,
                                   default=defaults["network_dim"]),
        "alpha": require_int(payload, "alpha", minimum=1, maximum=256,
                             default=defaults["alpha"]),
        "resolution": require_int(payload, "resolution", minimum=256, maximum=1536,
                                  default=defaults["resolution"]),
        "batch_size": require_int(payload, "batch_size", minimum=1, maximum=16,
                                  default=defaults["batch_size"]),
        "scheduler": require_choice(payload, "scheduler", SCHEDULERS,
                                    default=defaults["scheduler"]),
        "optimizer": require_choice(payload, "optimizer", OPTIMIZERS,
                                    default=defaults["optimizer"]),
        "precision": require_choice(payload, "precision", PRECISIONS,
                                    default=defaults["precision"]),
        "save_every": require_int(payload, "save_every", minimum=1, maximum=50,
                                  default=defaults["save_every"]),
        "sample_prompt": optional_str(payload, "sample_prompt"),
    }
    if params["save_every"] > params["epochs"]:
        raise InputError("params.save_every cannot exceed params.epochs")
    return params


def training_schedule(params: dict, image_count: int) -> dict:
    """Our contract counts epochs; ai-toolkit counts optimiser steps. One epoch is every
    image shown `repeats` times, batched — the whole translation lives here."""
    steps_per_epoch = math.ceil(image_count * params["repeats"] / params["batch_size"])
    total_steps = steps_per_epoch * params["epochs"]
    save_every_steps = steps_per_epoch * params["save_every"]
    return {
        "steps_per_epoch": steps_per_epoch,
        "total_steps": total_steps,
        "save_every_steps": save_every_steps,
        "expected_saves": max(1, total_steps // save_every_steps),
    }


def build_config(
    family: str,
    params: dict,
    *,
    name: str,
    base_model: str,
    dataset_dir: str,
    output_dir: str,
    image_count: int,
    seed: int,
    final_samples: list[dict] | None = None,
    every_checkpoint: bool = False,
) -> dict:
    """Translate the job contract into an ostris/ai-toolkit job config.

    Key names follow ai-toolkit's own config modules (`toolkit/config_modules.py`:
    NetworkConfig.linear/linear_alpha, TrainConfig.steps/lr/lr_scheduler/dtype,
    DatasetConfig.num_repeats/caption_ext, SaveConfig.save_every) and the shape of
    `config/examples/train_lora_flux_24gb.yaml`.
    """
    schedule = training_schedule(params, image_count)
    train = {
        "batch_size": params["batch_size"],
        "steps": schedule["total_steps"],
        "gradient_accumulation_steps": 1,
        "train_unet": True,
        "train_text_encoder": False,
        "gradient_checkpointing": True,
        "noise_scheduler": FAMILY_NOISE_SCHEDULER[family],
        "optimizer": params["optimizer"],
        "lr": params["lr"],
        "lr_scheduler": params["scheduler"],
        "dtype": params["precision"],
    }
    process = {
        "type": "sd_trainer",
        "training_folder": output_dir,
        "device": "cuda:0",
        "network": {
            "type": "lora",
            "linear": params["network_dim"],
            "linear_alpha": params["alpha"],
        },
        "save": {
            "dtype": "float16",
            "save_every": schedule["save_every_steps"],
            # Every save is an artefact the user may want, and they are all uploaded
            # after the run — so nothing may be pruned mid-run.
            "max_step_saves_to_keep": schedule["expected_saves"],
            "push_to_hub": False,
        },
        "datasets": [
            {
                "folder_path": dataset_dir,
                # Captions ship as .txt sidecars with the trigger word already first,
                # so ai-toolkit's own trigger_word injection stays off.
                "caption_ext": "txt",
                "caption_dropout_rate": 0.05,
                "shuffle_tokens": False,
                "cache_latents_to_disk": True,
                "num_repeats": params["repeats"],
                "resolution": [params["resolution"]],
            }
        ],
        "train": train,
        "model": {"name_or_path": base_model, **FAMILY_ARCH[family]},
    }
    if params["sample_prompt"]:
        process["sample"] = {
            **FAMILY_SAMPLE[family],
            "sample_every": schedule["save_every_steps"],
            "sample_start_step": 0,
            "width": params["resolution"],
            "height": params["resolution"],
            "prompts": [params["sample_prompt"]],
            "neg": "",
            "seed": seed,
            "walk_seed": False,
            "sample_steps": 20,
        }
    elif final_samples:
        # ai-toolkit always samples when training finishes. With `every_checkpoint` it also
        # samples at each save, so the checkpoints can be compared on the same renders;
        # otherwise an interval past the end never fires mid-run. Each entry of `samples`
        # (ai-toolkit's SampleItem) carries its own weight, seed and size.
        process["sample"] = {
            **FAMILY_SAMPLE[family],
            "sample_every": (
                schedule["save_every_steps"] if every_checkpoint else schedule["total_steps"] + 1
            ),
            "width": params["resolution"],
            "height": params["resolution"],
            "samples": [_sample_item(render, seed) for render in final_samples],
            "neg": "",
            "seed": seed,
            "walk_seed": False,
            "sample_steps": 20,
        }
        train["skip_first_sample"] = True
    else:
        # Sampling costs minutes of GPU time per save; skip it when nobody asked.
        train["disable_sampling"] = True

    return {
        "job": "extension",
        "config": {"name": name, "process": [process]},
        "meta": {"name": name, "version": "1.0"},
    }


def _sample_item(render: dict, run_seed: int) -> dict:
    item = {
        "prompt": render["prompt"],
        "network_multiplier": render["lora_weight"],
        "seed": render["seed"] if render["seed"] is not None else run_seed,
    }
    if render["width"] is not None:
        item["width"] = render["width"]
    if render["height"] is not None:
        item["height"] = render["height"]
    return item


def run_training(config_path: Path, env: dict):
    """Default trainer: stream ai-toolkit's stdout line by line, then check its exit."""
    command = [sys.executable, str(AI_TOOLKIT_DIR / "run.py"), str(config_path)]
    process = subprocess.Popen(
        command,
        cwd=str(AI_TOOLKIT_DIR),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
        env={**os.environ, **env},
    )
    # Keep the tail of the trainer's own output: "exited with code 1" alone cost a
    # paid debugging round-trip; the last lines carry the actual Python error.
    tail = deque(maxlen=40)
    try:
        for line in process.stdout:
            tail.append(line)
            yield line
    finally:
        process.stdout.close()
    if process.wait() != 0:
        detail = "".join(tail)[-1400:]
        raise TrainingError(
            f"ai-toolkit exited with code {process.returncode}\n"
            f"--- trainer output tail ---\n{detail}"
        )


def handler(job: dict, *, trainer=run_training, session=None) -> dict:
    session = session or requests.Session()
    job_input = job.get("input") or {}
    reporter = ProgressReporter.from_input(job_input, job.get("id"), session=session)
    return run_guarded(
        lambda: _train(job, trainer, session, reporter),
        fallback_code="training_failed",
        reporter=reporter,
    )


def _train(job: dict, trainer, session, progress: ProgressReporter) -> dict:
    started = time.monotonic()
    job_input = job.get("input") or {}
    progress.post(
        "start",
        metrics={"image": os.environ.get("RUNPOD_ENDPOINT_ID", ""), "rev": REV},
    )
    parsed = parse_input(job_input)
    params = parsed["params"]
    # ai-toolkit hands the seed to np.random.seed, which requires < 2**32 — our
    # JSON-safe seeds go up to 2**53 (live failure: "Seed must be between 0 and
    # 2**32 - 1"). The job still echoes the full-range seed it derived from.
    seed = draw_seed(parsed["seed"]) % (2**32)
    target = UploadTarget.from_input(job_input.get("upload"))

    with tempfile.TemporaryDirectory() as workdir:
        root = Path(workdir)
        progress.post("download")
        zip_path = root / "dataset.zip"
        download_to_path(
            parsed["dataset_zip_url"], zip_path, session=session, max_bytes=MAX_DATASET_BYTES
        )
        dataset = extract_dataset_zip(zip_path, root / "dataset")
        base_model = _resolve_checkpoint(parsed["base_checkpoint"], session)

        output_dir = root / "output"
        output_dir.mkdir()
        config = build_config(
            parsed["family"],
            params,
            name=parsed["output_name"],
            base_model=base_model,
            dataset_dir=str(dataset.images_dir),
            output_dir=str(output_dir),
            image_count=dataset.image_count,
            seed=seed,
            final_samples=parsed["final_samples"],
            every_checkpoint=parsed["samples_every_checkpoint"],
        )
        config_path = root / "job.yaml"
        config_path.write_text(yaml.safe_dump(config, sort_keys=False))

        schedule = training_schedule(params, dataset.image_count)
        progress.post("train", step=0, total=schedule["total_steps"],
                      metrics={"epoch": 0, "total_epochs": params["epochs"]})
        # ai-toolkit seeds itself from the environment (run.py reads SEED).
        final_loss = _follow_training(
            trainer(config_path, {"SEED": str(seed)}), progress, params, schedule
        )

        progress.post("upload")
        save_root = output_dir / parsed["output_name"]
        uploader = BlobUploader(target, session=session, api_url=target.api_url)
        files = _upload_checkpoints(uploader, save_root, parsed["output_name"], schedule)
        if not files:
            raise TrainingError("training produced no .safetensors checkpoint")
        uploaded_samples = _upload_samples(uploader, save_root)
        samples = [pathname for _, pathname in uploaded_samples]

    return {
        "files": files,
        "samples": samples,
        "test_renders": _test_renders(parsed, uploaded_samples, seed, schedule),
        "metrics": {"final_loss": final_loss, "wall_s": round(time.monotonic() - started, 3)},
        "seed": seed,
        "params": {**params, "family": parsed["family"], "steps": schedule["total_steps"]},
    }


# Post within an epoch too, so a long epoch still moves the bar: at every whole percent
# step of the run, and at least this often while steps keep arriving.
PROGRESS_MIN_PCT_STEP = 1
PROGRESS_MAX_SILENCE_S = 20


def _follow_training(
    lines, progress: ProgressReporter, params: dict, schedule: dict, clock=time.monotonic
):
    """Consume trainer output and post progress as optimiser steps complete.

    ai-toolkit reports progress through a tqdm bar (`step/total` plus a `loss:` postfix);
    parsing it is best-effort — a format change costs progress updates, not the run.
    Each post counts optimiser steps, so the backend's percentage moves within an epoch,
    and carries `eta_s`, measured from the first step: model loading happens before it,
    so counting from the job's start would overstate the time left.
    """
    total_steps = schedule["total_steps"]
    final_loss = None
    reported_epoch = 0
    reported_pct = 0
    reported_at = clock()
    first_step_at = None
    first_step = None
    for raw in lines:
        # tqdm redraws with carriage returns, so one read can hold several updates.
        for fragment in str(raw).replace("\r", "\n").split("\n"):
            loss_match = _LOSS_PATTERN.search(fragment)
            if loss_match:
                final_loss = float(loss_match.group(1))
            step_match = _STEP_PATTERN.search(fragment)
            if not step_match:
                continue
            step = min(int(step_match.group(1)), total_steps)
            now = clock()
            if first_step_at is None:
                first_step_at, first_step = now, step
            epoch = min(step // schedule["steps_per_epoch"], params["epochs"])
            pct = step * 100 // total_steps
            due = (
                epoch > reported_epoch
                or pct >= reported_pct + PROGRESS_MIN_PCT_STEP
                or now - reported_at >= PROGRESS_MAX_SILENCE_S
            )
            if not due:
                continue
            reported_epoch, reported_pct, reported_at = epoch, pct, now
            done_since_first = step - first_step
            eta_s = (
                round((now - first_step_at) * (total_steps - step) / done_since_first)
                if done_since_first > 0
                else None
            )
            progress.post(
                "train",
                step=step,
                total=total_steps,
                metrics={
                    "epoch": epoch,
                    "total_epochs": params["epochs"],
                    "loss": final_loss,
                    "step": step,
                    "eta_s": eta_s,
                },
            )
    return final_loss


def _upload_checkpoints(uploader: BlobUploader, save_root: Path, name: str, schedule: dict):
    """ai-toolkit writes `<name>_000000250.safetensors` per save and `<name>.safetensors`
    at the end (BaseSDTrainProcess.save, save_root = training_folder/<name>)."""
    checkpoints = []
    for path in save_root.glob(f"{name}*.safetensors"):
        step_match = _CHECKPOINT_STEP_PATTERN.search(path.name)
        step = int(step_match.group(1)) if step_match else schedule["total_steps"]
        checkpoints.append((step, step_match is None, path))

    files = []
    # Ascending by step so the final checkpoint is last, as the Deliver tab lists them.
    for step, is_final, path in sorted(checkpoints, key=lambda item: (item[0], item[1])):
        files.append(
            {
                "pathname": uploader.upload_file(path, path.name),
                "epoch": _epoch_for_step(step, schedule),
                "final": is_final,
            }
        )
    return files


def _epoch_for_step(step: int, schedule: dict) -> int:
    return max(1, round(step / schedule["steps_per_epoch"]))


# ai-toolkit names a sample `<time>__<step>_<index>.<ext>` (BaseSDTrainProcess.sample).
_SAMPLE_NAME_PATTERN = re.compile(r"__(\d+)_(\d+)\.(?:jpe?g|png)$")


def _test_renders(
    parsed: dict, samples: list[tuple[str, str]], seed: int, schedule: dict
) -> list[dict]:
    """The samples labelled the way a Test render is, each with the epoch of the checkpoint
    it was rendered at. ai-toolkit numbers each round's files in the order of `samples`,
    so file index i is render i."""
    final = parsed["final_samples"]
    if not final or parsed["params"]["sample_prompt"]:
        return []
    resolution = parsed["params"]["resolution"]
    labelled = []
    for position, (name, pathname) in enumerate(samples):
        match = _SAMPLE_NAME_PATTERN.search(name)
        index = int(match.group(2)) if match else position
        if index >= len(final):
            continue
        step = int(match.group(1)) if match else schedule["total_steps"]
        render = final[index]
        labelled.append({
            "pathname": pathname, "prompt": render["prompt"],
            "seed": render["seed"] if render["seed"] is not None else seed,
            "lora_weight": render["lora_weight"],
            "width": render["width"] or resolution, "height": render["height"] or resolution,
            "epoch": _epoch_for_step(step, schedule),
        })
    return labelled


def _upload_samples(uploader: BlobUploader, save_root: Path) -> list[tuple[str, str]]:
    """Each sample's local file name, which carries its step, and its uploaded pathname."""
    samples_dir = save_root / "samples"
    if not samples_dir.is_dir():
        return []
    return [
        (path.name, uploader.upload_file(path, f"samples/{path.name}"))
        for path in sorted(samples_dir.iterdir())
        if path.suffix.lower() in (".png", ".jpg", ".jpeg")
    ]


def _resolve_checkpoint(checkpoint: dict, session) -> str:
    """An `hf_repo` loads through Hugging Face's own cache; a `url` (a Civitai file) is
    downloaded once per worker into the model cache, keyed by the catalogue id."""
    if "hf_repo" in checkpoint:
        return checkpoint["hf_repo"]
    local = cached_download(
        checkpoint["url"], checkpoint["id"], kind="checkpoints", keep=KEEP_CHECKPOINTS,
        session=session, max_bytes=MAX_CHECKPOINT_BYTES,
    )
    return str(local)


if __name__ == "__main__":
    import runpod

    init_sentry()
    runpod.serverless.start({"handler": handler})
