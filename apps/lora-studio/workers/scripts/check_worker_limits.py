"""Daily check that every RunPod pool can still take work (specs/011-reliable-generation, Story 5).

RunPod lowers an endpoint's worker limit to 0 after 7 days with no requests, and then
refuses every job. The app restores the limit when it next submits; this check reports
a drop before anyone needs the pool. It only reads from RunPod and changes nothing.

Usage:
    RUNPOD_API_KEY=... RUNPOD_ENDPOINT_QWEN_EDIT=... RUNPOD_ENDPOINT_LORA_TRAIN=... \
        RUNPOD_ENDPOINT_PREVIEW=... python3 apps/lora-studio/workers/scripts/check_worker_limits.py
    python3 apps/lora-studio/workers/scripts/check_worker_limits.py --self-test

Exits 1, naming each short pool, when a limit is below what the pool is meant to have.
"""

import json
import os
import sys
import urllib.request

API_URL = "https://api.runpod.io/v2/serverless/{endpoint_id}"

# Endpoint ids come from the same environment variables the backend reads, so the check
# follows whichever endpoints the deployment uses. Limits match
# apps/lora-studio/api/src/modules/runpod/domain/pool.js DEFAULT_WORKER_LIMITS.
POOLS = {
    "qwen-image-edit": {"endpoint_env": "RUNPOD_ENDPOINT_QWEN_EDIT", "expected": 4},
    "lora-train": {"endpoint_env": "RUNPOD_ENDPOINT_LORA_TRAIN", "expected": 2},
    "preview-render": {"endpoint_env": "RUNPOD_ENDPOINT_PREVIEW", "expected": 2},
}


def read_limit(endpoint_id, api_key):
    request = urllib.request.Request(
        API_URL.format(endpoint_id=endpoint_id),
        headers={"Authorization": f"Bearer {api_key}"},
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        return json.load(response)["workers"]["max"]


def short_pools(limits):
    """Each pool whose limit is below what it is meant to have, as a line to print."""
    return [
        f"{name}: worker limit {limits[name]}, expected {pool['expected']}"
        for name, pool in POOLS.items()
        if limits[name] < pool["expected"]
    ]


def self_test():
    assert short_pools({"qwen-image-edit": 4, "lora-train": 2, "preview-render": 3}) == []
    assert short_pools({"qwen-image-edit": 0, "lora-train": 2, "preview-render": 2}) == [
        "qwen-image-edit: worker limit 0, expected 4"
    ]
    print("self-test passed")


def main():
    if "--self-test" in sys.argv:
        self_test()
        return 0

    api_key = os.environ.get("RUNPOD_API_KEY")
    if not api_key:
        print("RUNPOD_API_KEY is not set. Add it as a repository secret.")
        return 1

    endpoint_ids = {name: os.environ.get(pool["endpoint_env"]) for name, pool in POOLS.items()}
    missing = [POOLS[name]["endpoint_env"] for name, value in endpoint_ids.items() if not value]
    if missing:
        print(f"{', '.join(missing)} not set. Add each as a repository variable or secret.")
        return 1

    limits = {name: read_limit(endpoint_id, api_key) for name, endpoint_id in endpoint_ids.items()}
    problems = short_pools(limits)
    for name, limit in limits.items():
        print(f"{name}: worker limit {limit}")
    if problems:
        print("\nPools below their intended limit. Raise them in Settings → Workers:")
        print("\n".join(problems))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
