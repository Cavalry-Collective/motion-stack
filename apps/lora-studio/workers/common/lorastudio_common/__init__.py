"""Shared building blocks for the LoRA Studio RunPod workers.

Handlers stay thin: they validate their own contract, call a pipeline, and let this
package do the downloading, uploading, progress posting, and error shaping.
"""

from __future__ import annotations

import random
import traceback
from collections.abc import Callable

from .blob import BlobUploader, UploadError, UploadTarget
from .gpu_catalogue import (
    GPU_CATALOGUE,
    GpuSpec,
    eligible_gpu_type_ids,
    incompatible_gpu_type_ids,
)
from .inputs import (
    Dataset,
    DownloadError,
    InputError,
    download_to_path,
    extract_dataset_zip,
    optional_str,
    require_choice,
    require_dict,
    require_float,
    require_int,
    require_seed,
    require_str,
    require_url,
)
from .monitoring import init_sentry, report_failure
from .progress import ProgressReporter

__all__ = [
    "GPU_CATALOGUE",
    "BlobUploader",
    "Dataset",
    "DownloadError",
    "GpuSpec",
    "InputError",
    "ProgressReporter",
    "UploadError",
    "UploadTarget",
    "download_to_path",
    "draw_seed",
    "eligible_gpu_type_ids",
    "error_response",
    "extract_dataset_zip",
    "incompatible_gpu_type_ids",
    "init_sentry",
    "optional_str",
    "require_choice",
    "require_dict",
    "require_float",
    "require_int",
    "require_seed",
    "require_str",
    "require_url",
    "run_guarded",
]

# Every failure the workers know how to name. Anything else is the caller's
# `fallback_code` — usually the pipeline blowing up (OOM, bad weights, CUDA fault).
_ERROR_CODES: tuple[tuple[type[Exception], str], ...] = (
    (InputError, "invalid_input"),
    (DownloadError, "download_failed"),
    (UploadError, "upload_failed"),
)

# 2^53 keeps the seed exactly representable in the JSON the backend stores it in.
MAX_SEED = 2**53 - 1


def error_response(code: str, message: str) -> dict:
    return {"error": {"code": code, "message": message}}


def run_guarded(
    work: Callable[[], dict],
    *,
    fallback_code: str,
    reporter: ProgressReporter | None = None,
) -> dict:
    """Run a handler body, turning known failures into contract error objects.

    RunPod marks a job FAILED on an unhandled exception, which loses the reason and
    (for `invalid_input`) tells the backend to retry something that can never succeed.

    If `reporter` is given, every exception is also posted to the backend before this
    returns — deployed workers have been coming back COMPLETED with no output at all,
    dying somewhere in model load, with no logs to explain why. This is the trace of
    last resort for that case.
    """
    try:
        return work()
    except Exception as exc:  # noqa: BLE001 — the whole point is to classify everything
        if reporter is not None:
            reporter.post_error(
                f"{type(exc).__name__}: {exc}\n{traceback.format_exc()[-1500:]}"
            )
        for error_type, code in _ERROR_CODES:
            if isinstance(exc, error_type):
                return error_response(code, str(exc))
        report_failure(exc)
        return error_response(fallback_code, f"{type(exc).__name__}: {exc}")


def draw_seed(seed: int | None, rng: random.Random | None = None) -> int:
    """Use the caller's seed, or draw one — either way the job echoes it back so the
    exact render can be reproduced later."""
    if seed is not None:
        return seed
    return (rng or random).randint(0, MAX_SEED)
