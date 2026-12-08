"""A download cache that outlives the job, so a warm worker reuses what it fetched.

Without it every job streamed its checkpoint (about 7 GB for a Civitai SDXL file) and its
LoRA into a temp dir that was deleted when the job ended, so a second Test render on the
same warm worker paid the whole download again. Files here live until the worker is
recycled, or until the cache evicts them to stay inside the container disk.

The cache sits on the container disk unless MODEL_CACHE_DIR names another folder. It never
moves to `/runpod-volume` on its own: RunPod mounts its read-only model cache there too, and
two workers writing one shared global volume left a truncated file that broke every later job.
"""

from __future__ import annotations

import hashlib
import os
import re
from pathlib import Path
from urllib.parse import urlsplit

from .inputs import download_to_path

CONTAINER_CACHE = Path("/root/.cache/lorastudio")

# A container disk holds two SDXL checkpoints with room to spare; FLUX-family files only
# arrive by hf_repo, which Hugging Face's own cache keeps.
KEEP_CHECKPOINTS = 2
KEEP_LORAS = 8


def cache_root() -> Path:
    override = os.environ.get("MODEL_CACHE_DIR")
    if override:
        return Path(override)
    return CONTAINER_CACHE


def url_key(url: str) -> str:
    """A key for a file whose URL is signed per job: the address without its query."""
    parts = urlsplit(url)
    return hashlib.sha256(f"{parts.netloc}{parts.path}".encode()).hexdigest()[:24]


def cached_download(url: str, key: str, *, kind: str, keep: int, session, max_bytes: int) -> Path:
    """Return a local copy of `url` stored under `key`, downloading it only on a miss."""
    folder = cache_root() / kind
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{re.sub(r'[^A-Za-z0-9._-]', '_', key)}.safetensors"
    if path.is_file() and path.stat().st_size > 0:
        os.utime(path)
        return path

    # Written beside the final name and renamed, so a worker killed mid-download never
    # leaves a truncated file that a later job would trust.
    partial = path.with_suffix(".part")
    download_to_path(url, partial, session=session, max_bytes=max_bytes)
    os.replace(partial, path)
    _evict(folder, keep=keep, current=path)
    return path


def _evict(folder: Path, *, keep: int, current: Path) -> None:
    cached = sorted(
        folder.glob("*.safetensors"), key=lambda file: file.stat().st_mtime, reverse=True
    )
    for stale in [file for file in cached if file != current][max(keep - 1, 0):]:
        stale.unlink(missing_ok=True)
