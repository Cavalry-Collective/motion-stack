"""Job-input validation, URL downloads, and dataset-zip extraction.

Workers receive every file as an HTTPS URL and never hold storage credentials, so
downloading is a first-class concern: it retries, caps the number of bytes it will
write, and reports failure with a code the backend can act on.
"""

from __future__ import annotations

import json
import os
import re
import time
import zipfile
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlparse

DEFAULT_MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024
DEFAULT_RETRIES = 3
# (connect, read) — a cold CDN can stall well past the connect timeout.
DEFAULT_TIMEOUT = (10, 120)
_CHUNK_BYTES = 1024 * 1024
# A dataset is at most a few hundred images; anything past this is a malformed or
# hostile zip, refused before a byte is written.
MAX_DATASET_UNZIPPED_BYTES = 4 * 1024 * 1024 * 1024
# Transport errors quote the request path, query included ("url: /a?token=…").
_QUERY = re.compile(r"\?[^\s)'\"]*")


class InputError(Exception):
    """The job input does not match CONTRACTS.md. Never the worker's fault."""


class DownloadError(Exception):
    """An input URL could not be fetched within the retry budget or size cap."""


def require_dict(payload: object, field: str) -> dict:
    if not isinstance(payload, dict):
        raise InputError(f"{field} must be an object")
    return payload


def require_str(payload: dict, field: str, *, max_length: int = 20_000) -> str:
    value = payload.get(field)
    if not isinstance(value, str) or not value.strip():
        raise InputError(f"{field} is required and must be a non-empty string")
    if len(value) > max_length:
        raise InputError(f"{field} must be at most {max_length} characters")
    return value


def optional_str(payload: dict, field: str, default: str | None = None) -> str | None:
    value = payload.get(field)
    if value is None:
        return default
    if not isinstance(value, str):
        raise InputError(f"{field} must be a string")
    return value


def require_url(payload: dict, field: str) -> str:
    value = require_str(payload, field, max_length=4096)
    parsed = urlparse(value)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise InputError(f"{field} must be an http(s) URL")
    return value


def require_int(
    payload: dict,
    field: str,
    *,
    minimum: int,
    maximum: int,
    default: int | None = None,
) -> int:
    value = payload.get(field, default)
    if value is None:
        raise InputError(f"{field} is required")
    # bool is an int subclass in Python and would silently pass the range check.
    if isinstance(value, bool) or not isinstance(value, int):
        raise InputError(f"{field} must be an integer")
    if not minimum <= value <= maximum:
        raise InputError(f"{field} must be between {minimum} and {maximum}")
    return value


def require_float(
    payload: dict,
    field: str,
    *,
    minimum: float,
    maximum: float,
    default: float | None = None,
) -> float:
    value = payload.get(field, default)
    if value is None:
        raise InputError(f"{field} is required")
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise InputError(f"{field} must be a number")
    if not minimum <= value <= maximum:
        raise InputError(f"{field} must be between {minimum} and {maximum}")
    return float(value)


def require_choice(payload: dict, field: str, choices: tuple[str, ...], default: str | None = None):
    value = payload.get(field, default)
    if value not in choices:
        raise InputError(f"{field} must be one of {', '.join(choices)}")
    return value


def require_seed(payload: dict, field: str = "seed") -> int | None:
    """Seeds are optional on input; the handler draws one and echoes it back."""
    value = payload.get(field)
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value < 2**53:
        raise InputError(f"{field} must be an integer between 0 and 2^53")
    return value


def download_to_path(
    url: str,
    destination: str | os.PathLike[str],
    *,
    session,
    max_bytes: int = DEFAULT_MAX_DOWNLOAD_BYTES,
    retries: int = DEFAULT_RETRIES,
    timeout: tuple[int, int] = DEFAULT_TIMEOUT,
    backoff_seconds: float = 2.0,
    sleep=time.sleep,
) -> Path:
    """Stream `url` to `destination`, retrying transient failures. Returns the path."""
    path = Path(destination)
    display_url = _redacted_url(url)
    path.parent.mkdir(parents=True, exist_ok=True)
    last_error: Exception | None = None

    for attempt in range(retries):
        if attempt:
            sleep(backoff_seconds * attempt)
        try:
            with session.get(url, stream=True, timeout=timeout) as response:
                status = response.status_code
                if status >= 500 or status == 429:
                    raise DownloadError(f"GET {display_url} returned {status}")
                if status >= 400:
                    # 4xx is a bad URL, not a blip — retrying only burns GPU seconds.
                    raise _Permanent(f"GET {display_url} returned {status}")
                _stream_to_file(response, path, display_url, max_bytes)
            return path
        except _Permanent as exc:
            raise DownloadError(str(exc)) from exc
        except _SizeExceeded:
            raise
        except Exception as exc:  # noqa: BLE001 — retry any transport failure
            last_error = exc

    detail = _QUERY.sub("", str(last_error).replace(url, display_url))
    raise DownloadError(
        f"failed to download {display_url} after {retries} attempts: {detail}"
    )


def _redacted_url(url: str) -> str:
    """Keep useful host/path context without persisting signed query credentials."""
    parsed = urlparse(url)
    host = parsed.hostname or ""
    try:
        port = f":{parsed.port}" if parsed.port else ""
    except ValueError:
        port = ""
    return parsed._replace(netloc=f"{host}{port}", query="", fragment="").geturl()


def _stream_to_file(response, path: Path, url: str, max_bytes: int) -> None:
    declared = response.headers.get("content-length") if hasattr(response, "headers") else None
    if declared and declared.isdigit() and int(declared) > max_bytes:
        raise _SizeExceeded(f"{url} is {declared} bytes, over the {max_bytes} byte cap")

    written = 0
    with open(path, "wb") as handle:
        for chunk in response.iter_content(chunk_size=_CHUNK_BYTES):
            if not chunk:
                continue
            written += len(chunk)
            if written > max_bytes:
                raise _SizeExceeded(f"{url} exceeds the {max_bytes} byte cap")
            handle.write(chunk)


class _Permanent(Exception):
    """Internal marker: do not retry."""


class _SizeExceeded(DownloadError):
    """Internal marker: the cap is a contract, so it is never retried."""


@dataclass(frozen=True)
class Dataset:
    """A validated training dataset unpacked from the backend's zip."""

    images_dir: Path
    trigger_word: str
    image_count: int
    resolution: int


def extract_dataset_zip(zip_path: str | os.PathLike[str], destination: str | os.PathLike[str]):
    """Unpack the fixed dataset layout: manifest.json + images/NNN.png + images/NNN.txt.

    Layout is defined in CONTRACTS.md and produced by the backend, so anything else is
    an invalid input rather than a worker failure.
    """
    target = Path(destination)
    target.mkdir(parents=True, exist_ok=True)
    try:
        with zipfile.ZipFile(zip_path) as archive:
            for member in archive.namelist():
                # Zip entries are attacker-controlled in principle; refuse traversal.
                if member.startswith("/") or ".." in Path(member).parts:
                    raise InputError(f"dataset zip contains an unsafe path: {member}")
            unpacked = sum(entry.file_size for entry in archive.infolist())
            if unpacked > MAX_DATASET_UNZIPPED_BYTES:
                raise InputError(
                    f"dataset zip unpacks to {unpacked} bytes, "
                    f"over the {MAX_DATASET_UNZIPPED_BYTES} byte cap"
                )
            archive.extractall(target)
    except zipfile.BadZipFile as exc:
        raise InputError(f"dataset zip is not a readable zip archive: {exc}") from exc

    manifest_path = target / "manifest.json"
    if not manifest_path.is_file():
        raise InputError("dataset zip is missing manifest.json")
    try:
        manifest = json.loads(manifest_path.read_text())
    except json.JSONDecodeError as exc:
        raise InputError(f"manifest.json is not valid JSON: {exc}") from exc
    manifest = require_dict(manifest, "manifest.json")

    images_dir = target / "images"
    if not images_dir.is_dir():
        raise InputError("dataset zip is missing the images/ folder")
    suffixes = (".png", ".jpg", ".jpeg")
    images = sorted(p for p in images_dir.iterdir() if p.suffix.lower() in suffixes)
    if not images:
        raise InputError("dataset zip contains no images")
    missing_captions = [p.name for p in images if not p.with_suffix(".txt").is_file()]
    if missing_captions:
        raise InputError(f"dataset images are missing .txt captions: {missing_captions[:5]}")

    trigger_word = require_str(manifest, "trigger_word", max_length=100)
    resolution = require_int(manifest, "resolution", minimum=256, maximum=2048, default=1024)
    declared_count = require_int(manifest, "count", minimum=1, maximum=1000, default=len(images))
    if declared_count != len(images):
        raise InputError(
            f"manifest.json declares {declared_count} images but the zip contains {len(images)}"
        )

    return Dataset(
        images_dir=images_dir,
        trigger_word=trigger_word,
        image_count=len(images),
        resolution=resolution,
    )
