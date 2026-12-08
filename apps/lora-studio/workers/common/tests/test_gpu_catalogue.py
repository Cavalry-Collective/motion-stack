"""The GPU catalogue is hand-maintained, so its shape is what tests can guard."""

from __future__ import annotations

import pytest
from lorastudio_common.gpu_catalogue import (
    GPU_CATALOGUE,
    eligible_gpu_type_ids,
    find,
    incompatible_gpu_type_ids,
)

# The pin as deployed on `lora-studio-qwen-image-edit` (<qwen-edit-endpoint-id>), read from the
# RunPod API on 2026-08-12. Refresh this when the pin changes; it is what makes the
# compatibility test run against reality rather than an invented list.
DEPLOYED_PIN = [
    "NVIDIA RTX 6000 Ada Generation",
    "NVIDIA L40",
    "NVIDIA L40S",
    "NVIDIA RTX PRO 6000 Blackwell Server Edition",
    "NVIDIA RTX PRO 6000 Blackwell Workstation Edition",
    "NVIDIA RTX PRO 6000 Blackwell Max-Q Workstation Edition",
]


class TestCatalogueShape:
    def test_every_entry_states_a_capacity(self):
        assert all(spec.nominal_gb > 0 for spec in GPU_CATALOGUE.values())

    def test_usable_memory_is_always_less_than_the_marketing_figure(self):
        for name, spec in GPU_CATALOGUE.items():
            assert spec.usable_vram_gib < spec.nominal_gb, name

    def test_the_48gb_class_lands_on_the_capacity_the_live_oom_reported(self):
        # "GPU 0 has 44.39 GiB total" — the number the whole load plan is sized against.
        assert GPU_CATALOGUE["NVIDIA L40S"].usable_vram_gib == pytest.approx(44.4, abs=0.1)

    def test_lookup_ignores_case_and_surrounding_space(self):
        assert find("  nvidia l40s  ") is GPU_CATALOGUE["NVIDIA L40S"]

    def test_an_uncatalogued_card_is_not_invented(self):
        assert find("NVIDIA Totally Made Up 9000") is None


class TestComputeCapability:
    @pytest.mark.parametrize(
        "name,expected",
        [
            ("NVIDIA L40S", 8.9),
            ("NVIDIA RTX 6000 Ada Generation", 8.9),
            ("NVIDIA A40", 8.6),
            ("NVIDIA RTX A6000", 8.6),
            ("NVIDIA A100 80GB PCIe", 8.0),
            ("NVIDIA RTX PRO 4500 Blackwell", 12.0),
        ],
    )
    def test_known_cards_carry_the_capability_that_gates_quantisation(self, name, expected):
        assert GPU_CATALOGUE[name].compute_capability == expected

    def test_non_cuda_hardware_has_no_capability_rather_than_a_zero(self):
        # A zero would silently pass a ">= 0" style check; None cannot.
        assert GPU_CATALOGUE["AMD Instinct MI300X OAM"].compute_capability is None


class TestEligibility:
    def test_fp8_at_the_current_floor_excludes_every_ampere_card(self):
        eligible = eligible_gpu_type_ids(min_vram_gib=32.0, min_compute_capability=8.9)
        assert "NVIDIA A40" not in eligible
        assert "NVIDIA RTX A6000" not in eligible
        assert "NVIDIA L40S" in eligible

    def test_int8_admits_ampere_at_the_same_memory_floor(self):
        eligible = eligible_gpu_type_ids(min_vram_gib=32.0, min_compute_capability=8.0)
        assert "NVIDIA A40" in eligible
        assert "NVIDIA RTX A6000" in eligible

    def test_nf4_at_24gb_opens_a_wider_pool_than_fp8_at_48(self):
        nf4 = eligible_gpu_type_ids(min_vram_gib=22.0, min_compute_capability=6.0)
        fp8 = eligible_gpu_type_ids(min_vram_gib=44.0, min_compute_capability=8.9)
        assert len(nf4) > len(fp8)

    def test_the_cheapest_adequate_card_is_offered_first(self):
        # gpuTypeIds order is RunPod's rent priority, so a 96 GB card must not sit ahead
        # of a 24 GB one that would have done.
        eligible = eligible_gpu_type_ids(min_vram_gib=22.0, min_compute_capability=8.0)
        sizes = [GPU_CATALOGUE[name].nominal_gb for name in eligible]
        assert sizes == sorted(sizes)

    def test_non_cuda_hardware_is_never_eligible(self):
        eligible = eligible_gpu_type_ids(min_vram_gib=22.0, min_compute_capability=6.0)
        assert "AMD Instinct MI300X OAM" not in eligible


class TestPinCompatibility:
    def test_the_deployed_pin_is_valid_for_the_fp8_load_it_serves(self):
        assert (
            incompatible_gpu_type_ids(
                DEPLOYED_PIN, min_vram_gib=32.0, min_compute_capability=8.9
            )
            == []
        )

    def test_an_ampere_card_in_an_fp8_pin_is_reported_by_name(self):
        # The exact defect that killed a whole run on the torchao CUDA>=8.9 assert.
        offenders = incompatible_gpu_type_ids(
            [*DEPLOYED_PIN, "NVIDIA RTX A6000"],
            min_vram_gib=32.0,
            min_compute_capability=8.9,
        )
        assert offenders == ["NVIDIA RTX A6000"]

    def test_a_card_too_small_for_the_load_is_reported_by_name(self):
        offenders = incompatible_gpu_type_ids(
            ["NVIDIA L40S", "NVIDIA L4"], min_vram_gib=32.0, min_compute_capability=8.9
        )
        assert offenders == ["NVIDIA L4"]

    def test_an_uncatalogued_card_is_treated_as_incompatible_rather_than_assumed_safe(self):
        offenders = incompatible_gpu_type_ids(
            ["NVIDIA Totally Made Up 9000"], min_vram_gib=22.0, min_compute_capability=6.0
        )
        assert offenders == ["NVIDIA Totally Made Up 9000"]


class TestPreviewFloorIsNotOverSized:
    """The preview pin is sized for the largest family in *ordinary* use, not for the
    largest requirement any load path could produce (spec 008, FR-017a).

    A FLUX or Krea checkpoint supplied by URL cannot be split, so its text encoder stays
    resident and it needs 42.39 GiB against the repo path's 33.54. Sizing the pin for that
    case would shrink the pool for every ordinary job to protect an escape hatch no
    catalogue checkpoint uses — the single-file path is refused per job instead.

    Without this test the two figures are one careless edit apart, and raising the floor
    fails silently: the pin still builds, just smaller.
    """

    # Residency plus the 11.0 GiB activation reserve, from the preview worker's plan.
    FLUX_REPO_FLOOR = 33.54
    FLUX_SINGLE_FILE_FLOOR = 42.39

    def test_the_ordinary_floor_admits_cards_the_worst_case_floor_would_exclude(self):
        ordinary = eligible_gpu_type_ids(
            min_vram_gib=self.FLUX_REPO_FLOOR, min_compute_capability=8.0
        )
        worst_case = eligible_gpu_type_ids(
            min_vram_gib=self.FLUX_SINGLE_FILE_FLOOR, min_compute_capability=8.0
        )
        excluded = set(ordinary) - set(worst_case)
        assert excluded, (
            "sizing the pin for the single-file path would cost nothing, which means one "
            "of the two floors has drifted — re-derive them from the worker's plan_load"
        )

    def test_the_smallest_card_in_the_pin_cannot_hold_a_single_file_flux(self):
        """States the trade-off as an assertion: the pin deliberately contains cards that
        must refuse one load path, and the capacity guard is what makes that safe."""
        smallest = eligible_gpu_type_ids(
            min_vram_gib=self.FLUX_REPO_FLOOR, min_compute_capability=8.0
        )[0]
        spec = find(smallest)
        assert spec.usable_vram_gib >= self.FLUX_REPO_FLOOR
        assert spec.usable_vram_gib < self.FLUX_SINGLE_FILE_FLOOR


class TestUnattachableCardsAreNeverOffered:
    """A pin built from this module has to be one the endpoint API will accept.

    `PATCH /v1/endpoints/<id>` answers HTTP 400 when `gpuTypeIds` contains a MIG partition
    and rejects the whole request — so one unattachable name costs every other class in
    the list, and the failure gives no clue which entry caused it (observed 2026-08-13,
    spec 008; found by bisecting one class at a time).
    """

    def test_no_mig_partition_is_ever_eligible(self):
        # Floors low enough that every catalogued card would otherwise qualify.
        offered = eligible_gpu_type_ids(min_vram_gib=1.0, min_compute_capability=1.0)
        assert not [name for name in offered if "MIG" in name]

    def test_the_mig_entries_are_still_catalogued_so_a_pin_naming_one_is_explainable(self):
        """Dropping them from the catalogue entirely would make `find` return None and the
        compatibility check report 'uncatalogued' rather than the real reason."""
        assert find("NVIDIA RTX PRO 6000 Blackwell Server Edition MIG 2g.48gb") is not None

    def test_a_normal_card_is_still_attachable(self):
        assert find("NVIDIA A40").attachable is True
