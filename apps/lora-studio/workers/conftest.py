"""Test support shared by every worker.

Worker directories are named after their RunPod endpoints (`qwen-image-edit`), which is
not an importable module name, and all three define a module called `handler` — so tests
load them by path under a unique name instead of importing them.

The fakes below stand in for the network and for the GPU pipelines, so the full handler
path runs on a laptop with no CUDA, no models, and no outbound requests.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

WORKERS_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(WORKERS_DIR / "common"))
sys.path.insert(0, str(WORKERS_DIR / "scripts"))

# The smoke harness already loads a worker by path; sharing its loader keeps one copy
# and means every test run also imports the harness.
from local_smoke import load_worker  # noqa: E402  (depends on the sys.path lines above)

__all__ = ["load_worker"]


@pytest.fixture(autouse=True)
def model_cache_dir(tmp_path, monkeypatch):
    """Each test gets its own model cache, so a download in one never satisfies another."""
    folder = tmp_path / "model-cache"
    monkeypatch.setenv("MODEL_CACHE_DIR", str(folder))
    return folder


class FakeResponse:
    def __init__(self, status_code=200, json_body=None, content=b"", headers=None):
        self.status_code = status_code
        self._json = json_body if json_body is not None else {}
        self.content = content
        self.headers = headers or {}

    def json(self):
        return self._json

    def iter_content(self, chunk_size=1):
        for start in range(0, len(self.content), chunk_size):
            yield self.content[start : start + chunk_size]

    def __enter__(self):
        return self

    def __exit__(self, *exc_info):
        return False


class FakeSession:
    """Records every call and replays queued responses; raises if a call is unexpected."""

    def __init__(self, downloads=None, token=None):
        self.downloads = downloads or {}
        self.token = token
        self.requests = []
        self.posts = []
        self.upload_failure = None
        self.download_failure = None

    def get(self, url, stream=False, timeout=None):
        self.requests.append(("GET", url))
        if self.download_failure is not None:
            raise self.download_failure
        if url not in self.downloads:
            return FakeResponse(status_code=404)
        content = self.downloads[url]
        return FakeResponse(content=content, headers={"content-length": str(len(content))})

    def post(self, url, json=None, headers=None, timeout=None):
        self.posts.append({"url": url, "body": json, "headers": headers or {}})
        if self.token is not None:
            return FakeResponse(json_body={"clientToken": self.token})
        return FakeResponse()

    def request(self, method, url, headers=None, data=None, timeout=None):
        body = data.read() if hasattr(data, "read") else data
        self.requests.append(
            {"method": method, "url": url, "headers": headers or {}, "body": body}
        )
        if self.upload_failure is not None:
            return FakeResponse(status_code=self.upload_failure, json_body={"error": "nope"})
        headers = headers or {}
        if headers.get("x-mpu-action") == "create":
            return FakeResponse(json_body={"key": "blob-key", "uploadId": "upload-1"})
        if headers.get("x-mpu-action") == "upload":
            part = headers.get("x-mpu-part-number")
            return FakeResponse(json_body={"etag": f"etag-{part}"})
        return FakeResponse(json_body={"url": f"https://blob.example/{url}", "pathname": url})

    @property
    def uploads(self):
        return [r for r in self.requests if isinstance(r, dict)]


class FakeImage:
    """Stands in for a PIL image: the handlers only ever save it."""

    def __init__(self, marker="image"):
        self.marker = marker
        self.saved_to = None

    def save(self, path):
        self.saved_to = path
        Path(path).write_bytes(f"{self.marker}".encode())


@pytest.fixture
def upload_input():
    return {"kind": "vercel-blob-client-token", "token": "vercel_blob_client_st0re_abc",
            "prefix": "workflows/w1/items"}


@pytest.fixture
def dataset_zip(tmp_path):
    """A minimal valid dataset zip, in the layout CONTRACTS.md fixes."""

    def build(count=3, trigger_word="mei_person", resolution=1024, omit_captions=False):
        import zipfile

        path = tmp_path / f"dataset_{count}_{omit_captions}.zip"
        with zipfile.ZipFile(path, "w") as archive:
            archive.writestr(
                "manifest.json",
                json.dumps(
                    {"trigger_word": trigger_word, "count": count, "resolution": resolution}
                ),
            )
            for index in range(count):
                archive.writestr(f"images/{index:03d}.png", b"png-bytes")
                if not omit_captions:
                    archive.writestr(f"images/{index:03d}.txt", f"{trigger_word}, a photo")
        return path

    return build
