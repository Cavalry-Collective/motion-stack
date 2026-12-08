#!/usr/bin/env python3
"""Run any worker handler against a JSON job file, without RunPod.

    python apps/lora-studio/workers/scripts/local_smoke.py qwen-image-edit job.json --fake

`--fake` swaps the GPU pipeline and every HTTP call for stand-ins, so the whole handler
path — validation, download, upload, progress, output shape — runs on a laptop. Without
it the handler runs for real and needs CUDA, the baked models, and reachable URLs.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import sys
from pathlib import Path

WORKERS_DIR = Path(__file__).resolve().parent.parent
WORKERS = ("qwen-image-edit", "lora-train", "preview-render")

# Smallest valid PNG (1x1, transparent) — enough for a fake pipeline to "render".
_PNG_1PX = bytes.fromhex(
    "89504e470d0a1a0a0000000d494844520000000100000001080600000"
    "01f15c4890000000a49444154789c6360000002000100ffff03000006000557bfabd4"
    "0000000049454e44ae426082"
)


def load_worker(worker: str):
    """Import `apps/lora-studio/workers/<worker>/handler.py` under a collision-free module name.

    The directories are named after their RunPod endpoints, which are not importable
    module names, and every worker's module is called `handler`.
    """
    module_name = f"{worker.replace('-', '_')}_handler"
    if module_name in sys.modules:
        return sys.modules[module_name]
    spec = importlib.util.spec_from_file_location(module_name, WORKERS_DIR / worker / "handler.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    spec.loader.exec_module(module)
    return module


class _FakeResponse:
    def __init__(self, status_code=200, json_body=None, content=b""):
        self.status_code = status_code
        self._json = json_body or {}
        self.content = content
        self.headers = {"content-length": str(len(content))}

    def json(self):
        return self._json

    def iter_content(self, chunk_size=1):
        yield self.content

    def __enter__(self):
        return self

    def __exit__(self, *exc_info):
        return False


class _FakeSession:
    """Serves any download and accepts any upload, narrating what a real run would do."""

    def get(self, url, stream=False, timeout=None):
        print(f"  download  {url}")
        content = _fake_dataset_zip() if url.endswith(".zip") else _PNG_1PX
        return _FakeResponse(content=content)

    def post(self, url, json=None, headers=None, timeout=None):
        print(f"  progress  {json}" if "progress" in url else f"  token     {url}")
        return _FakeResponse(json_body={"clientToken": "vercel_blob_client_fake_token"})

    def request(self, method, url, headers=None, data=None, timeout=None):
        print(f"  upload    {method} {url}")
        action = (headers or {}).get("x-mpu-action")
        if action == "create":
            return _FakeResponse(json_body={"key": "fake-key", "uploadId": "fake-upload"})
        if action == "upload":
            return _FakeResponse(json_body={"etag": "fake-etag"})
        return _FakeResponse(json_body={"pathname": url})


class _FakeImage:
    def save(self, path):
        Path(path).write_bytes(_PNG_1PX)


def _fake_dataset_zip(count: int = 4) -> bytes:
    """A dataset zip in the CONTRACTS.md layout, so lora-train's unpacking runs for real."""
    import io
    import zipfile

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr(
            "manifest.json",
            json.dumps({"trigger_word": "smoke_person", "count": count, "resolution": 1024}),
        )
        for index in range(count):
            archive.writestr(f"images/{index:03d}.png", _PNG_1PX)
            archive.writestr(f"images/{index:03d}.txt", "smoke_person, a photo")
    return buffer.getvalue()


def _fake_overrides(worker: str) -> dict:
    if worker == "qwen-image-edit":
        return {
            "editor_factory": lambda model, progress: (
                lambda source, params: _FakeImage()
            )
        }
    if worker == "preview-render":
        return {
            "renderer_factory": lambda family, checkpoint, is_local, lora, progress: (
                lambda params: _FakeImage()
            )
        }
    return {"trainer": _fake_trainer}


def _fake_trainer(config_path: Path, env: dict):
    import yaml

    config = yaml.safe_load(Path(config_path).read_text())
    process = config["config"]["process"][0]
    name = config["config"]["name"]
    save_root = Path(process["training_folder"]) / name
    save_root.mkdir(parents=True, exist_ok=True)
    total = process["train"]["steps"]
    for step in range(1, total + 1):
        yield f"{step}/{total} lr: 1.0e-04 loss: 1.0e-01\r"
    (save_root / f"{name}.safetensors").write_bytes(b"fake-lora")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("worker", choices=WORKERS)
    parser.add_argument("job_file", help="JSON file holding {\"id\": …, \"input\": {…}}")
    parser.add_argument("--fake", action="store_true", help="stub the pipeline and all HTTP")
    args = parser.parse_args()

    job = json.loads(Path(args.job_file).read_text())
    job.setdefault("id", "local-smoke")
    module = load_worker(args.worker)

    overrides = {"session": _FakeSession(), **_fake_overrides(args.worker)} if args.fake else {}
    print(f"running {args.worker} ({'fake' if args.fake else 'real'})")
    result = module.handler(job, **overrides)
    print(json.dumps(result, indent=2, default=str))
    return 1 if "error" in result else 0


if __name__ == "__main__":
    sys.exit(main())
