"""The backend and the workers must offer the same model families.

The backend declares which families exist in `CHECKPOINT_FAMILIES`
(`apps/lora-studio/api/src/modules/training/domain/checkpoints.js`). The checkpoints themselves
live in each instance's database, and each must name one of these families. Each worker
declares its own `FAMILIES` tuple by hand, in Python, on the other side of a network
boundary.

Nothing connected the two, and they drifted: the catalogue offered `krea` and `h3` while
both workers accepted only `sdxl` and `flux`, so every Krea job was refused at input
validation before a GPU was ever rented. The failure is silent at deploy time and only
shows up when an operator picks the family (spec 008, FR-028).

Parsing JavaScript from a Python test is ugly. The alternative — publishing the family
list through an API the workers call at build time — is a build-pipeline change for one
list of three strings, and it would not run in CI where there is no backend. A regex over
a one-line constant that changes a few times a year is the cheaper guard.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from conftest import load_worker

LORA_STUDIO_ROOT = Path(__file__).resolve().parents[3]
CATALOGUE = (
    LORA_STUDIO_ROOT / "api" / "src" / "modules" / "training" / "domain" / "checkpoints.js"
)
# Workers that take a `family` on their job input. `qwen-image-edit` is excluded on
# purpose: it edits dataset images and never loads a LoRA, so it has no family at all.
FAMILY_WORKERS = ("preview-render", "lora-train")


def catalogue_families() -> set[str]:
    """Every family the backend offers as a trainable target.

    Reads the quoted strings of the one-line `CHECKPOINT_FAMILIES = [...]` constant.
    """
    source = CATALOGUE.read_text(encoding="utf-8")
    declaration = re.search(
        r"^export const CHECKPOINT_FAMILIES = \[([^\]]*)\];", source, re.MULTILINE
    )
    if declaration is None:
        return set()
    return set(re.findall(r'"([a-z0-9]+)"', declaration.group(1)))


def test_the_catalogue_is_readable_and_not_empty():
    """A regex that silently matches nothing would make every other test here vacuous."""
    families = catalogue_families()
    assert CATALOGUE.exists(), f"catalogue moved — this guard is pointing at {CATALOGUE}"
    assert families, "parsed no families from the catalogue; the regex or the file shape changed"


@pytest.mark.parametrize("worker_name", FAMILY_WORKERS)
def test_a_worker_accepts_every_family_the_catalogue_offers(worker_name):
    """The drift that shipped: catalogue offers krea, worker rejects it at validation."""
    worker = load_worker(worker_name)
    missing = catalogue_families() - set(worker.FAMILIES)
    assert not missing, (
        f"{worker_name} rejects {sorted(missing)}, which the checkpoint catalogue offers as a "
        f"trainable target. A job for it fails at input validation before a GPU is rented."
    )


@pytest.mark.parametrize("worker_name", FAMILY_WORKERS)
def test_a_worker_offers_no_family_the_catalogue_cannot_produce(worker_name):
    """The other direction. A family no checkpoint can produce is an option that leads
    nowhere — which is how `krea` lingered in Settings as a prompt slot nothing read."""
    worker = load_worker(worker_name)
    unproducible = set(worker.FAMILIES) - catalogue_families()
    assert not unproducible, (
        f"{worker_name} accepts {sorted(unproducible)}, which no catalogue checkpoint produces."
    )


def test_both_workers_agree_with_each_other():
    """A LoRA trained for a family must be renderable in it. If the two lists diverge,
    one side accepts work the other cannot finish, and the gap only shows at preview
    time — after the training spend."""
    preview, train = (set(load_worker(name).FAMILIES) for name in FAMILY_WORKERS)
    assert preview == train, (
        f"preview-render and lora-train disagree: "
        f"preview-only={sorted(preview - train)}, train-only={sorted(train - preview)}"
    )


def test_the_supported_families_are_the_three_the_operator_chose():
    """Spec 008: SDXL, FLUX and Krea. H3 was removed because no worker can serve it.

    Pinned deliberately. The tests above only prove the two sides agree — they would
    both pass if a family were added to the catalogue and both workers together, which
    is a decision that should be made on purpose rather than noticed later.
    """
    assert catalogue_families() == {"sdxl", "flux", "krea"}
