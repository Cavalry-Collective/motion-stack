"""What each rentable GPU is, so a pin can be checked against what a worker needs.

RunPod's catalogue API reports a card's memory but **not** its CUDA compute capability,
and compute capability is what decides whether a quantisation scheme will run at all —
torchao's fp8 asserts >= 8.9, so an Ampere card in the pin kills the run on load
(apps/lora-studio/workers/README.md, 2026-08-03). That number has to come from
somewhere, so it lives here, keyed by the exact `gpuTypeIds` string RunPod uses.

Memory is the *nominal* marketing figure. `usable_vram_gib` converts it to what the
driver actually reports, which is the number a load plan must budget against: the live
OOM on a 48 GB card read "GPU 0 has 44.39 GiB total".
"""

from __future__ import annotations

from dataclasses import dataclass

# Nominal GB is 1000-based marketing capacity; the driver reports GiB of usable memory
# after ECC and the display/compute reservation. 44.39/48 on the observed L40S is the
# ratio this uses, and it matches the 24 GB class (22.2 GiB) and the 80 GB class too.
USABLE_VRAM_RATIO = 0.925


@dataclass(frozen=True)
class GpuSpec:
    """A rentable card. `compute_capability` is None for non-CUDA hardware."""

    nominal_gb: int
    compute_capability: float | None
    # Whether a serverless endpoint will accept this name in `gpuTypeIds`. The MIG
    # partitions are catalogued because the availability API reports them and a pin
    # naming one has to be explainable — but `PATCH /v1/endpoints/<id>` answers HTTP 400
    # and rejects the *whole* request when one is present, taking every other class in
    # the list down with it (observed 2026-08-13, spec 008). Kept out of `eligible_*`
    # so a pin built from this module is one the API will actually take.
    attachable: bool = True

    @property
    def usable_vram_gib(self) -> float:
        return round(self.nominal_gb * USABLE_VRAM_RATIO, 1)


# Architecture → compute capability, for the comment-free reader:
#   Blackwell datacenter (B200/B300)            10.0
#   Blackwell workstation (RTX PRO *, RTX 50xx) 12.0
#   Hopper (H100/H200)                           9.0
#   Ada (L4/L40/RTX *0*0 Ada/RTX 40xx)           8.9  <- torchao fp8 floor
#   Ampere GA100 (A100)                          8.0
#   Ampere GA10x (A40/A6000/A5000/RTX 30xx)      8.6
#   Volta (V100)                                 7.0
GPU_CATALOGUE: dict[str, GpuSpec] = {
    # Blackwell — datacenter
    "NVIDIA B200": GpuSpec(180, 10.0),
    "NVIDIA B300 SXM6 AC": GpuSpec(288, 10.0),
    # Blackwell — workstation and consumer
    "NVIDIA GeForce RTX 5080": GpuSpec(16, 12.0),
    "NVIDIA GeForce RTX 5090": GpuSpec(32, 12.0),
    "NVIDIA RTX PRO 4000 Blackwell": GpuSpec(24, 12.0),
    "NVIDIA RTX PRO 4500 Blackwell": GpuSpec(32, 12.0),
    "NVIDIA RTX PRO 4500 Blackwell Server Edition": GpuSpec(32, 12.0),
    "NVIDIA RTX PRO 5000 Blackwell": GpuSpec(48, 12.0),
    "NVIDIA RTX PRO 6000 Blackwell Max-Q Workstation Edition": GpuSpec(96, 12.0),
    "NVIDIA RTX PRO 6000 Blackwell Server Edition": GpuSpec(96, 12.0),
    "NVIDIA RTX PRO 6000 Blackwell Server Edition MIG 1g.24gb": GpuSpec(24, 12.0, attachable=False),
    "NVIDIA RTX PRO 6000 Blackwell Server Edition MIG 2g.48gb": GpuSpec(48, 12.0, attachable=False),
    "NVIDIA RTX PRO 6000 Blackwell Workstation Edition": GpuSpec(96, 12.0),
    # Hopper
    "NVIDIA H100 80GB HBM3": GpuSpec(80, 9.0),
    "NVIDIA H100 NVL": GpuSpec(94, 9.0),
    "NVIDIA H100 PCIe": GpuSpec(80, 9.0),
    "NVIDIA H200": GpuSpec(141, 9.0),
    "NVIDIA H200 NVL": GpuSpec(143, 9.0),
    # Ada
    "NVIDIA GeForce RTX 4070 Ti": GpuSpec(12, 8.9),
    "NVIDIA GeForce RTX 4080": GpuSpec(16, 8.9),
    "NVIDIA GeForce RTX 4080 SUPER": GpuSpec(16, 8.9),
    "NVIDIA GeForce RTX 4090": GpuSpec(24, 8.9),
    "NVIDIA L4": GpuSpec(24, 8.9),
    "NVIDIA L40": GpuSpec(48, 8.9),
    "NVIDIA L40S": GpuSpec(48, 8.9),
    "NVIDIA RTX 2000 Ada Generation": GpuSpec(16, 8.9),
    "NVIDIA RTX 4000 Ada Generation": GpuSpec(20, 8.9),
    "NVIDIA RTX 4000 SFF Ada Generation": GpuSpec(20, 8.9),
    "NVIDIA RTX 5000 Ada Generation": GpuSpec(32, 8.9),
    "NVIDIA RTX 6000 Ada Generation": GpuSpec(48, 8.9),
    # Ampere GA100
    "NVIDIA A100 80GB PCIe": GpuSpec(80, 8.0),
    "NVIDIA A100-SXM4-40GB": GpuSpec(40, 8.0),
    "NVIDIA A100-SXM4-80GB": GpuSpec(80, 8.0),
    # Ampere GA10x
    "NVIDIA A40": GpuSpec(48, 8.6),
    "NVIDIA GeForce RTX 3070": GpuSpec(8, 8.6),
    "NVIDIA GeForce RTX 3080": GpuSpec(10, 8.6),
    "NVIDIA GeForce RTX 3080 Ti": GpuSpec(12, 8.6),
    "NVIDIA GeForce RTX 3090": GpuSpec(24, 8.6),
    "NVIDIA GeForce RTX 3090 Ti": GpuSpec(24, 8.6),
    "NVIDIA RTX A2000": GpuSpec(6, 8.6),
    "NVIDIA RTX A4000": GpuSpec(16, 8.6),
    "NVIDIA RTX A4500": GpuSpec(20, 8.6),
    "NVIDIA RTX A5000": GpuSpec(24, 8.6),
    "NVIDIA RTX A6000": GpuSpec(48, 8.6),
    # Volta
    "Tesla V100-PCIE-16GB": GpuSpec(16, 7.0),
    "Tesla V100-SXM2-16GB": GpuSpec(16, 7.0),
    # Not CUDA. Present so a pin naming it is rejected for a stated reason rather than
    # for being unknown.
    "AMD Instinct MI300X OAM": GpuSpec(192, None),
}

_BY_LOWER_NAME = {name.lower(): name for name in GPU_CATALOGUE}


def find(gpu_type_id: str) -> GpuSpec | None:
    """The spec for a RunPod `gpuTypeIds` entry, or None when it is not catalogued."""
    canonical = _BY_LOWER_NAME.get(gpu_type_id.strip().lower())
    return GPU_CATALOGUE[canonical] if canonical else None


def eligible_gpu_type_ids(*, min_vram_gib: float, min_compute_capability: float) -> list[str]:
    """Every catalogued card that can run a load needing this much memory and capability.

    Sorted smallest-usable-memory first, which is a reasonable default and cheap to read.

    It is **not** a lever, whatever the order suggests. A list sent to
    `PATCH /v1/endpoints/<id>` price-ordered came back stored in a different order
    entirely (observed 2026-08-13, spec 008), so rent priority is the provider's to decide
    and sorting here cannot buy a cheaper card. Cost is controlled by which classes are in
    the list, not by their order.
    """
    matches = [
        (name, spec)
        for name, spec in GPU_CATALOGUE.items()
        if spec.compute_capability is not None
        and spec.attachable
        and spec.compute_capability >= min_compute_capability
        and spec.usable_vram_gib >= min_vram_gib
    ]
    return [name for name, _ in sorted(matches, key=lambda pair: (pair[1].nominal_gb, pair[0]))]


def incompatible_gpu_type_ids(
    gpu_type_ids: list[str], *, min_vram_gib: float, min_compute_capability: float
) -> list[str]:
    """Which of `gpu_type_ids` cannot run this load, and are therefore a pin defect.

    Returns the offending names rather than a bare boolean so a failing check can say
    which card is wrong — the A6000 that killed a run was invisible in a pass/fail.
    An uncatalogued name is reported too: an unknown card is not a safe card.
    """
    offenders = []
    for gpu_type_id in gpu_type_ids:
        spec = find(gpu_type_id)
        if spec is None or spec.compute_capability is None:
            offenders.append(gpu_type_id)
        elif (
            spec.compute_capability < min_compute_capability
            or spec.usable_vram_gib < min_vram_gib
        ):
            offenders.append(gpu_type_id)
    return offenders
