from __future__ import annotations

import math
import re
from pathlib import Path

import pytest
from lorastudio_common.gpu_catalogue import GPU_CATALOGUE

from conftest import FakeImage, FakeSession, load_worker

worker = load_worker("qwen-image-edit")

SOURCE_URL = "https://blob.example/reference.png"

# The card the two live OOMs happened on, taken from the catalogue rather than written
# as 44.4 — so if the usable-memory ratio is ever corrected, these move with it.
L40S = GPU_CATALOGUE["NVIDIA L40S"]
L40S_GIB = L40S.usable_vram_gib


def card(name: str) -> worker.DeviceCapacity:
    """A `DeviceCapacity` for a real catalogued card, for tests that need a whole device
    rather than a bare capacity."""
    spec = GPU_CATALOGUE[name]
    return worker.DeviceCapacity(name, spec.usable_vram_gib, spec.compute_capability)


def job(**overrides):
    job_input = {
        "source_image_url": SOURCE_URL,
        "instruction": "turn her head three-quarters to her left",
        "upload": {
            "kind": "vercel-blob-client-token",
            "token": "vercel_blob_client_st0re_abc",
            "prefix": "workflows/w1/items/slot-3",
        },
        "progress_url": "https://studio.example/progress",
        "progress_secret": "s3cret",
    }
    job_input.update(overrides)
    return {"id": "job-1", "input": job_input}


def fake_editor_factory(calls):
    """Stands in for the GPU load, but drives the real `assemble`, so the phase trail a
    job reports is the production sequence rather than one the fake made up."""

    def factory(model, progress):
        calls.append(("load", model))
        worker.assemble(worker.plan_load(model, vram_gb=L40S_GIB), progress, fake_loaders())

        def editor(source_path, params):
            calls.append(("edit", source_path, params))
            return FakeImage()

        return editor

    return factory


def fake_loaders():
    """A stub per component. `pipeline` receives the components loaded before it, the
    same way the real `_load_pipeline` does."""
    return {
        "transformer": lambda plan, parts: "transformer",
        "text_encoder": lambda plan, parts: "text_encoder",
        "vae": lambda plan, parts: "vae",
        "pipeline": lambda plan, parts: {"parts": dict(parts), "repo": plan.repo},
    }


class Recorder:
    """A ProgressReporter with only the method the load path uses."""

    def __init__(self):
        self.phases = []

    def post(self, phase, **kwargs):
        self.phases.append(phase)
        return True


def session_with_source():
    return FakeSession(downloads={SOURCE_URL: b"source-bytes"})


class TestHappyPath:
    def test_edits_uploads_and_reports_the_effective_params(self):
        calls = []
        session = session_with_source()

        result = worker.handler(
            job(seed=99, steps=12, cfg=3.5, width=768, height=1024),
            editor_factory=fake_editor_factory(calls),
            session=session,
        )

        assert result["pathname"] == "workflows/w1/items/slot-3/job-1.png"
        assert result["seed"] == 99
        assert result["width"] == 768 and result["height"] == 1024
        assert set(result["timings"]) == {"load_s", "infer_s", "encode_s"}
        assert result["params"]["steps"] == 12
        assert result["params"]["cfg"] == 3.5
        assert result["params"]["model"] == "qwen-image-edit-2511-fp8"

        assert calls[0] == ("load", "qwen-image-edit-2511-fp8")
        assert calls[1][2]["instruction"] == "turn her head three-quarters to her left"

    @pytest.mark.parametrize(
        ("source_width", "source_height", "expected"),
        [
            # 2:3 and 3:2 land on the sizes Qwen's hosted product normalises to.
            (2000, 3000, (832, 1248)),
            (3000, 2000, (1248, 832)),
            (3000, 4000, (880, 1184)),
            (1290, 2796, (688, 1504)),
            (1920, 1080, (1360, 768)),
            (1024, 1024, (1024, 1024)),
        ],
    )
    def test_default_square_canvas_preserves_source_aspect(
        self, source_width, source_height, expected
    ):
        assert worker.preserve_source_aspect(source_width, source_height, 1024, 1024) == expected

    @pytest.mark.parametrize(
        ("source_width", "source_height"),
        [(2000, 3000), (3000, 2000), (3000, 4000), (1290, 2796), (1920, 1080), (1024, 1024)],
    )
    def test_every_aspect_gets_the_pixel_budget_it_asked_for(self, source_width, source_height):
        """The regression this guards: fitting the ratio inside the square instead of
        holding its area spent only 0.49-0.79 MP of the requested 1.05 MP on anything
        that was not square, and Qwen Image Edit goes soft below one megapixel."""
        width, height = worker.preserve_source_aspect(source_width, source_height, 1024, 1024)
        assert 0.97 <= (width * height) / (1024 * 1024) <= 1.03

    @pytest.mark.parametrize(
        ("source_width", "source_height"),
        [(2000, 3000), (3000, 4000), (1290, 2796), (1920, 1080), (4032, 3024)],
    )
    def test_the_source_framing_survives_the_rounding(self, source_width, source_height):
        width, height = worker.preserve_source_aspect(source_width, source_height, 1024, 1024)
        assert width % 16 == 0 and height % 16 == 0
        assert abs((width / height) / (source_width / source_height) - 1) < 0.02

    def test_a_bigger_budget_scales_both_edges(self):
        """`image_size` is a budget, not a bounding box: doubling the area must move both
        edges rather than pinning the long one."""
        assert worker.preserve_source_aspect(2000, 3000, 1024, 1024) == (832, 1248)
        assert worker.preserve_source_aspect(2000, 3000, 1440, 1440) == (1168, 1760)

    def test_explicit_canvas_is_not_overridden(self):
        assert worker.preserve_source_aspect(1290, 2796, 768, 1024) == (768, 1024)


class TestNoModelBake:
    """Model weights are never baked into a worker image — a standing project rule, not a
    tuning choice. They are fetched at runtime into HF_HOME on the RunPod network volume,
    so one download per datacenter serves every worker.

    A bake puts tens of GB into Docker layers, cannot fit on the CI runner, and rots
    silently: the qwen bake sat on 2509 through the whole 2511 cutover, baking weights no
    alias could ask for. This test covers all three workers so the rule cannot come back
    one Dockerfile at a time."""

    DOWNLOAD_CALLS = ("snapshot_download", "hf_hub_download", "huggingface-cli download")

    def _dockerfiles(self):
        from pathlib import Path

        workers_dir = Path(__file__).resolve().parent.parent.parent
        paths = sorted(workers_dir.glob("*/Dockerfile"))
        assert len(paths) == 3, f"expected 3 worker Dockerfiles, found {[p.name for p in paths]}"
        return [(p, p.read_text()) for p in paths]

    @staticmethod
    def _instructions(text):
        """Build instructions only. Comments are allowed to name the banned calls — the
        Dockerfiles say in prose not to add them."""
        return "\n".join(
            line for line in text.splitlines() if not line.lstrip().startswith("#")
        )

    def test_no_dockerfile_bakes_model_weights(self):
        for path, text in self._dockerfiles():
            build = self._instructions(text)
            name = path.parent.name
            for call in self.DOWNLOAD_CALLS:
                assert call not in build, f"{name}/Dockerfile bakes weights ({call})"
            assert "BAKE_MODELS" not in build, f"{name}/Dockerfile still has BAKE_MODELS"

    def test_every_worker_caches_weights_on_its_container_disk(self):
        """HF_HOME must point at a path that exists on a worker with no network volume.

        This used to assert the opposite — `/runpod-volume/` — because every endpoint
        mounted a shared cache volume. That volume is what pinned an endpoint to one
        datacenter, and pinning is what left `preview-render` unable to rent a GPU at all
        (specs/007, specs/008). No endpoint mounts one now, so `/runpod-volume` is not
        mounted and weights written there would go nowhere.

        The cost of this is real and accepted: each cold worker re-downloads its weights,
        measured at ~165 s for a preview batch. It buys a pool spanning 14 datacenters
        instead of one that could not rent.
        """
        for path, text in self._dockerfiles():
            name = path.parent.name
            assert "HF_HOME=/root/.cache/huggingface" in text, (
                f"{name}/Dockerfile HF_HOME must be on container disk — no endpoint has a "
                f"network volume, so /runpod-volume is not mounted"
            )
            assert "/runpod-volume" not in text, (
                f"{name}/Dockerfile still references /runpod-volume, which is not mounted"
            )


class TestCropToRequestedSize:
    """The rescue path for a Qwen build that ignores width/height and returns a square.
    It used to raise `NameError: Image` the moment it ran, so the job failed as
    `inference_failed` instead of being salvaged."""

    def test_a_correctly_sized_result_is_passed_through_untouched(self):
        from PIL import Image

        image = Image.new("RGB", (832, 1248))
        assert worker.crop_to_requested_size(image, 832, 1248) is image

    def test_a_square_result_is_centre_cropped_to_the_requested_size(self):
        from PIL import Image

        image = Image.new("RGB", (1024, 1024))
        assert worker.crop_to_requested_size(image, 832, 1248).size == (832, 1248)

    def test_the_crop_is_centred_rather_than_stretched(self):
        from PIL import Image

        # A left-half/right-half split: a centre crop of a wider source keeps the seam in
        # the middle, whereas a stretch would drag it off-centre.
        image = Image.new("RGB", (1024, 1024), "black")
        image.paste(Image.new("RGB", (512, 1024), "white"), (512, 0))

        cropped = worker.crop_to_requested_size(image, 512, 1024)

        assert cropped.getpixel((10, 512)) == (0, 0, 0)
        assert cropped.getpixel((501, 512)) == (255, 255, 255)

    def test_draws_and_echoes_a_seed_when_none_is_given(self):
        result = worker.handler(
            job(), editor_factory=fake_editor_factory([]), session=session_with_source()
        )
        assert isinstance(result["seed"], int)

    def test_posts_progress_for_each_phase(self):
        session = session_with_source()
        worker.handler(job(), editor_factory=fake_editor_factory([]), session=session)

        phases = [post["body"]["phase"] for post in session.posts]
        # The `load:` steps sit inside "load" and in component order, so a worker killed
        # while building the pipeline is localised by its last post.
        assert phases == [
            "start",
            "download",
            "load",
            "load:transformer",
            "load:text_encoder",
            "load:vae",
            "load:pipeline",
            "infer",
            # Posted again once denoising returns, carrying the peak-memory reading —
            # the measurement that decides how small a card this worker can accept.
            "infer",
            "upload",
        ]
        assert all(post["headers"]["X-Job-Secret"] == "s3cret" for post in session.posts)


class TestLoadPlan:
    """Two live OOMs shaped this: a host OOM that materialised 57.7 GB of bf16 weights
    in RAM, then a CUDA OOM that placed 37.3 GiB of weights on a 44.4 GiB card and left
    nothing for activations. These pin both halves of the arithmetic; the loaders
    themselves need a GPU to run."""

    ALIASES = [
        "qwen-image-edit-2511-fp8",
        "qwen-image-edit-2511",
    ]

    def test_the_fp8_alias_leaves_the_card_mostly_free_for_activations(self):
        plan = worker.plan_load("qwen-image-edit-2511-fp8", vram_gb=L40S_GIB)
        assert plan.quantisation == "fp8"
        assert plan.spills_to_cpu is False
        # transformer 40.9/2 + VAE 0.25; the 16.6 GB text encoder is parked on the host.
        assert plan.resident_vram_gb == pytest.approx(20.7)
        assert plan.inference_headroom_gb == pytest.approx(23.7)
        assert plan.fits_inference is True

    def test_the_text_encoder_is_parked_on_a_48gb_card(self):
        assert all(
            worker.plan_load(a, vram_gb=L40S_GIB).park_text_encoder for a in self.ALIASES
        )

    def test_a_96gb_card_keeps_the_text_encoder_resident_and_still_has_the_headroom(self):
        plan = worker.plan_load("qwen-image-edit-2511-int8-lightning-8step", vram_gb=94.97)
        assert plan.park_text_encoder is False
        assert plan.resident_vram_gb == pytest.approx(20.45 + 0.25 + 16.6)
        assert plan.inference_headroom_gb >= worker.ACTIVATION_HEADROOM_GB
        assert plan.host_ram_peak_gb == worker.LARGEST_SHARD_GB

    def test_a_spilling_plan_never_also_keeps_the_encoder_on_the_card(self):
        assert worker.plan_load("qwen-image-edit-2511", vram_gb=48.0).park_text_encoder

    @pytest.mark.parametrize("model", ALIASES)
    def test_every_alias_reserves_the_activation_headroom_that_was_missing(self, model):
        # The regression guard for the second OOM: infer asked for a single 5.06 GiB
        # allocation with 377 MiB free. No plan may leave less than the budget.
        plan = worker.plan_load(model, vram_gb=L40S_GIB)
        assert plan.fits_inference is True
        assert plan.inference_headroom_gb >= worker.ACTIVATION_HEADROOM_GB

    def test_keeping_the_text_encoder_resident_would_not_have_fitted(self):
        # Why the encoder is parked rather than merely quantised: adding it back to the
        # fp8 plan reproduces the 37.3 GiB residency that died at infer.
        plan = worker.plan_load("qwen-image-edit-2511-fp8", vram_gb=L40S_GIB)
        with_encoder = plan.resident_vram_gb + worker.TEXT_ENCODER_BF16_GB
        assert with_encoder == pytest.approx(37.3)
        assert L40S_GIB - with_encoder < worker.ACTIVATION_HEADROOM_GB

    def test_the_bf16_alias_spills_rather_than_eating_the_headroom(self):
        plan = worker.plan_load("qwen-image-edit-2511", vram_gb=L40S_GIB)
        assert plan.quantisation == "none"
        # 40.9 GB of transformer against a 38.15 GB budget on a 44.4 GiB card.
        assert plan.spills_to_cpu is True
        assert plan.fits_inference is True

    @pytest.mark.parametrize("model", ALIASES)
    def test_no_alias_ever_plans_to_hold_the_whole_model_in_host_ram(self, model):
        # The regression guard for the first OOM: peak host RAM stays inside the 40 GB
        # budget, and nowhere near the 57.7 GB the original path needed. fp8 is the
        # parked encoder alone (16.6); bf16 adds what it spills off the card.
        assert worker.plan_load(model, vram_gb=L40S_GIB).host_ram_peak_gb < 30.0

    def test_the_transformer_budget_is_passed_to_accelerate(self):
        # Without this cap `device_map="auto"` fills the card to the brim, which is what
        # left 377 MiB free at infer. 44.4 - 11.0 headroom - 0.25 VAE.
        plan = worker.plan_load("qwen-image-edit-2511-fp8", vram_gb=L40S_GIB)
        assert plan.max_memory[0] == "33.1GiB"
        assert "cpu" in plan.max_memory

    def test_a_smaller_card_spills_more(self):
        plan = worker.plan_load("qwen-image-edit-2511-fp8", vram_gb=24.0)
        assert plan.spills_to_cpu is True
        assert plan.fits_inference is True

    def test_an_unknown_alias_is_an_input_error(self):
        with pytest.raises(worker.InputError):
            worker.plan_load("sdxl", vram_gb=L40S_GIB)

    def test_the_chosen_plan_rides_along_on_the_load_posts(self):
        session = session_with_source()
        worker.handler(job(), editor_factory=fake_editor_factory([]), session=session)

        load_posts = [
            p["body"] for p in session.posts if p["body"]["phase"].startswith("load:")
        ]
        assert load_posts, "expected the load steps to post"
        for post in load_posts:
            assert post["metrics"]["vram_gb"] == pytest.approx(20.7)
            assert post["metrics"]["fits_inference"] is True


class TestSizesAgainstTheCardItLandedOn:
    """The hardcoded 44.4 GiB is what stopped any card outside the 48 GB class being
    added to the endpoint's pool, whatever a measurement said. These pin the replacement."""

    def test_the_plan_is_sized_against_the_capacity_it_is_given(self):
        small = worker.plan_load("qwen-image-edit-2511-nf4", vram_gb=22.2)
        large = worker.plan_load("qwen-image-edit-2511-nf4", vram_gb=L40S_GIB)
        assert small.inference_headroom_gb < large.inference_headroom_gb
        assert small.device_vram_gb == 22.2

    def test_there_is_no_hardcoded_card_capacity_left_to_fall_back_on(self):
        # The whole defect in one assertion: a caller that forgets to say which card it
        # is on must fail loudly rather than quietly assume a 48 GB one.
        assert not hasattr(worker, "GPU_VRAM_GB")
        with pytest.raises(TypeError):
            worker.plan_load("qwen-image-edit-2511-fp8")

    def test_the_card_it_ran_on_rides_along_on_the_load_posts(self):
        plan = worker.plan_load(
            "qwen-image-edit-2511-fp8", vram_gb=L40S_GIB, device=card("NVIDIA L40S")
        )
        metrics = worker._plan_metrics(plan)
        assert metrics["device_name"] == "NVIDIA L40S"
        assert metrics["device_vram_gb"] == pytest.approx(44.4, abs=0.1)
        assert metrics["compute_capability"] == 8.9
        assert metrics["quantisation"] == "fp8"


class TestReadDeviceCapacity:
    def test_a_machine_with_no_cuda_reports_no_capability_rather_than_raising(self):
        # Every test run is this case, and so is any local smoke run.
        device = worker.read_device_capacity()
        assert device.is_real_gpu is False
        assert device.compute_capability is None

    def test_a_probe_that_blows_up_is_still_answerable(self, monkeypatch):
        # A driver that errors must not fail the job before it starts; the guards below
        # simply cannot fire, which is the same position the worker was in before.
        import builtins

        real_import = builtins.__import__

        def explode(name, *args, **kwargs):
            if name == "torch":
                raise RuntimeError("no driver")
            return real_import(name, *args, **kwargs)

        monkeypatch.setattr(builtins, "__import__", explode)
        assert worker.read_device_capacity().is_real_gpu is False


class TestCapacityGuards:
    """Refused before a weight is fetched. The A6000 that died on torchao's CUDA>=8.9
    assert did so *after* downloading tens of GB."""

    def test_an_ampere_card_is_refused_for_fp8_naming_the_card(self):
        device = card("NVIDIA RTX A6000")
        plan = worker.plan_load(
            "qwen-image-edit-2511-fp8", vram_gb=device.total_vram_gb, device=device
        )
        with pytest.raises(worker.InputError) as excinfo:
            worker.check_device_can_run(plan, device)
        assert "RTX A6000" in str(excinfo.value)
        assert "8.9" in str(excinfo.value)

    def test_the_same_ampere_card_is_accepted_for_int8(self):
        # The point of the int8 alias: identical residency, a capability floor Ampere meets.
        device = card("NVIDIA RTX A6000")
        plan = worker.plan_load(
            "qwen-image-edit-2511-int8", vram_gb=device.total_vram_gb, device=device
        )
        worker.check_device_can_run(plan, device)

    def test_a_card_too_small_is_refused_with_the_shortfall_in_gib(self):
        device = card("NVIDIA L4")  # 24 GB, Ada — capability fine, memory not
        plan = worker.plan_load(
            "qwen-image-edit-2511-fp8", vram_gb=device.total_vram_gb, device=device
        )
        with pytest.raises(worker.InputError) as excinfo:
            worker.check_device_can_run(plan, device)
        assert "short" in str(excinfo.value)
        assert "L4" in str(excinfo.value)

    def test_the_bf16_alias_is_still_allowed_to_spill_rather_than_being_refused(self):
        # 57.7 GB of weights fit no rentable card. Accepting a slow host-offloaded run is
        # the documented point of keeping that alias, so the guard must not kill it.
        device = card("NVIDIA L40S")
        plan = worker.plan_load(
            "qwen-image-edit-2511", vram_gb=device.total_vram_gb, device=device
        )
        assert plan.spills_to_cpu is True
        worker.check_device_can_run(plan, device)

    def test_a_refusal_is_an_input_error_so_runpod_does_not_retry_it(self):
        # A retry rents a second card to fail the same way. `InputError` comes back as a
        # successful job carrying an error, which is what stops that.
        assert issubclass(worker.InputError, Exception)
        device = card("NVIDIA RTX A6000")
        plan = worker.plan_load(
            "qwen-image-edit-2511-fp8", vram_gb=device.total_vram_gb, device=device
        )
        session = session_with_source()

        def refusing_factory(model, progress):
            worker.check_device_can_run(plan, device)

        result = worker.handler(job(), editor_factory=refusing_factory, session=session)
        assert result["error"]["code"] == "invalid_input"

    def test_a_machine_with_no_gpu_is_not_second_guessed(self):
        # Off-GPU nothing loads anyway, so a probe that could not read the device must
        # not manufacture a refusal.
        device = worker.DeviceCapacity("cpu", 44.4, None)
        plan = worker.plan_load("qwen-image-edit-2511-fp8", vram_gb=44.4, device=device)
        worker.check_device_can_run(plan, device)


class TestQuantisationAliases:
    """What each scheme costs and which cards it admits — the arithmetic behind the
    endpoint's GPU pin, checkable without renting anything."""

    def test_int8_keeps_fp8_residency_but_drops_the_capability_floor_to_ampere(self):
        int8 = worker.plan_load("qwen-image-edit-2511-int8", vram_gb=L40S_GIB)
        fp8 = worker.plan_load("qwen-image-edit-2511-fp8", vram_gb=L40S_GIB)
        assert int8.resident_vram_gb == pytest.approx(fp8.resident_vram_gb)
        assert int8.min_compute_capability == 8.0
        assert fp8.min_compute_capability == 8.9

    def test_nf4_halves_residency_again(self):
        nf4 = worker.plan_load("qwen-image-edit-2511-nf4", vram_gb=L40S_GIB)
        # transformer 40.9/4 + VAE 0.25. The 48 GB card then has room for the encoder too.
        assert nf4.resident_vram_gb - worker.TEXT_ENCODER_BF16_GB == pytest.approx(10.48, abs=0.05)
        assert nf4.park_text_encoder is False
        assert nf4.min_compute_capability == 6.0

    def test_nf4_fits_a_24gb_card_even_at_the_unmeasured_activation_reserve(self):
        # This is what makes nf4 shippable before the peak is measured: it clears the
        # pessimistic 11 GiB budget on the smallest card in the widened pool.
        device = card("NVIDIA RTX A5000")  # 24 GB
        plan = worker.plan_load(
            "qwen-image-edit-2511-nf4", vram_gb=device.total_vram_gb, device=device
        )
        assert plan.fits_inference is True
        assert plan.spills_to_cpu is False
        worker.check_device_can_run(plan, device)

    def test_fp8_does_not_fit_that_same_24gb_card(self):
        # The contrast that makes the point: the scheme, not the card, is the constraint.
        device = card("NVIDIA RTX A5000")
        plan = worker.plan_load(
            "qwen-image-edit-2511-fp8", vram_gb=device.total_vram_gb, device=device
        )
        assert plan.required_vram_gb > device.total_vram_gb
        with pytest.raises(worker.InputError):
            worker.check_device_can_run(plan, device)

    def test_fits_inference_alone_would_have_waved_that_card_through(self):
        # Why the guard keys on `required_vram_gb`: `plan_load` clamps the transformer to
        # whatever is left and spills the rest, so `fits_inference` stays true on a card
        # far too small and the cost appears as a ~3x slower job rather than an error.
        device = card("NVIDIA RTX A5000")
        plan = worker.plan_load(
            "qwen-image-edit-2511-fp8", vram_gb=device.total_vram_gb, device=device
        )
        assert plan.fits_inference is True
        assert plan.spills_to_cpu is True

    @pytest.mark.parametrize("alias", sorted(worker.MODEL_SPECS))
    def test_every_alias_declares_a_known_quantisation_scheme(self, alias):
        assert worker.MODEL_SPECS[alias].quantisation in worker.QUANTISATIONS


class TestPeakMemoryReporting:
    def test_the_infer_post_carries_the_measurement_the_reserve_was_guessing(self):
        session = session_with_source()
        worker.handler(job(), editor_factory=fake_editor_factory([]), session=session)

        infer_posts = [p["body"] for p in session.posts if p["body"]["phase"] == "infer"]
        # Opened before the pipeline runs, closed after it with the reading attached.
        assert len(infer_posts) == 2
        assert infer_posts[0]["step"] == 0
        assert infer_posts[1]["step"] == infer_posts[1]["total"]

    def test_peak_metrics_are_empty_rather_than_invented_without_a_gpu(self):
        assert worker._peak_memory_metrics() == {}


class TestAssemble:
    def test_posts_a_phase_per_component_in_order(self):
        recorder = Recorder()
        worker.assemble(
            worker.plan_load("qwen-image-edit-2511-fp8", vram_gb=L40S_GIB), recorder, fake_loaders()
        )
        assert recorder.phases == [
            "load:transformer",
            "load:text_encoder",
            "load:vae",
            "load:pipeline",
        ]

    def test_the_pipeline_step_is_handed_the_components_loaded_before_it(self):
        pipeline = worker.assemble(
            worker.plan_load("qwen-image-edit-2511-fp8", vram_gb=L40S_GIB),
            Recorder(),
            fake_loaders(),
        )
        assert pipeline["parts"] == {
            "transformer": "transformer",
            "text_encoder": "text_encoder",
            "vae": "vae",
        }
        assert pipeline["repo"] == "Qwen/Qwen-Image-Edit-2511"


class TestBuildEditor:
    def test_a_warm_worker_reloads_nothing_and_posts_no_load_phases(self):
        worker._EDITORS.clear()
        try:
            first = worker.build_editor(
                "qwen-image-edit-2511-fp8", Recorder(), loaders=fake_loaders()
            )
            recorder = Recorder()
            again = worker.build_editor(
                "qwen-image-edit-2511-fp8", recorder, loaders=fake_loaders()
            )
            assert again is first
            assert recorder.phases == []
        finally:
            worker._EDITORS.clear()

    def test_switching_alias_drops_the_previous_pipeline_before_loading(self):
        worker._EDITORS.clear()
        try:
            worker.build_editor("qwen-image-edit-2511-int8", Recorder(), loaders=fake_loaders())
            worker.build_editor(
                "qwen-image-edit-2511-int8-lightning-8step", Recorder(), loaders=fake_loaders()
            )
            assert list(worker._EDITORS) == ["qwen-image-edit-2511-int8-lightning-8step"]
        finally:
            worker._EDITORS.clear()


    def test_a_cold_load_reports_whether_the_weights_came_from_runpods_cache(
        self, tmp_path, monkeypatch
    ):
        snapshot = tmp_path / "models--Qwen--Qwen-Image-Edit-2511" / "snapshots" / "abc123"
        snapshot.mkdir(parents=True)
        worker._EDITORS.clear()
        try:
            monkeypatch.setattr(worker, "RUNPOD_MODEL_CACHE", tmp_path / "absent")
            assert worker.build_editor(
                "qwen-image-edit-2511-int8", Recorder(), loaders=fake_loaders()
            ).weights_source == "hub"
            worker._EDITORS.clear()
            monkeypatch.setattr(worker, "RUNPOD_MODEL_CACHE", tmp_path)
            assert worker.build_editor(
                "qwen-image-edit-2511-int8", Recorder(), loaders=fake_loaders()
            ).weights_source == "runpod-cache"
        finally:
            worker._EDITORS.clear()


class TestLightning:
    @pytest.mark.parametrize("steps", [8, 4])
    def test_each_lightning_alias_names_the_bf16_lora_distilled_for_its_steps(self, steps):
        plan = worker.plan_load(
            f"qwen-image-edit-2511-int8-lightning-{steps}step", vram_gb=44.4
        )
        assert plan.lora_repo == "lightx2v/Qwen-Image-Edit-2511-Lightning"
        expected = f"Qwen-Image-Edit-2511-Lightning-{steps}steps-V1.0-bf16.safetensors"
        assert plan.lora_file == expected

    def test_a_lightning_alias_keeps_int8_residency_and_the_ampere_floor(self):
        lightning = worker.plan_load("qwen-image-edit-2511-int8-lightning-8step", vram_gb=44.4)
        base = worker.plan_load("qwen-image-edit-2511-int8", vram_gb=44.4)
        assert lightning.required_vram_gb == base.required_vram_gb
        assert lightning.min_compute_capability == 8.0

    def test_the_image_installs_peft_because_diffusers_loads_loras_through_it(self):
        requirements = (Path(worker.__file__).parent / "requirements.txt").read_text()
        assert any(spec.lora_file for spec in worker.MODEL_SPECS.values())
        assert re.search(r"^peft==", requirements, re.MULTILINE)

    def test_plain_aliases_load_no_lora(self):
        assert worker.plan_load("qwen-image-edit-2511-int8", vram_gb=44.4).lora_file is None

    def test_the_scheduler_uses_the_shift_the_lora_was_distilled_with(self):
        config = worker.lightning_scheduler_config()
        assert config["base_shift"] == config["max_shift"] == pytest.approx(math.log(3))
        assert config["use_dynamic_shifting"] is True
        assert config["shift_terminal"] is None


class TestFailures:
    @pytest.mark.parametrize(
        "overrides, expected",
        [
            ({"source_image_url": "not-a-url"}, "source_image_url"),
            ({"instruction": ""}, "instruction"),
            ({"width": 1000}, "width"),
            ({"steps": 500}, "steps"),
            ({"model": "sdxl"}, "model"),
        ],
    )
    def test_invalid_input_is_reported_without_crashing(self, overrides, expected):
        result = worker.handler(
            job(**overrides),
            editor_factory=fake_editor_factory([]),
            session=session_with_source(),
        )
        assert result["error"]["code"] == "invalid_input"
        assert expected in result["error"]["message"]

    def test_a_missing_upload_target_stops_the_job_before_any_gpu_work(self):
        payload = job()
        del payload["input"]["upload"]
        result = worker.handler(
            payload, editor_factory=fake_editor_factory([]), session=session_with_source()
        )
        assert result["error"]["code"] == "upload_failed"

    def test_an_unreachable_source_image_fails_the_job_as_download_failed(self):
        result = worker.handler(
            job(), editor_factory=fake_editor_factory([]), session=FakeSession()
        )
        assert result["error"]["code"] == "download_failed"

    def test_a_pipeline_crash_is_reported_as_inference_failed(self):
        def exploding_factory(model, progress):
            def editor(source_path, params):
                raise RuntimeError("CUDA out of memory")

            return editor

        result = worker.handler(
            job(), editor_factory=exploding_factory, session=session_with_source()
        )
        assert result["error"]["code"] == "inference_failed"
        assert "CUDA out of memory" in result["error"]["message"]

    def test_a_rejected_upload_is_reported_as_upload_failed(self):
        session = session_with_source()
        session.upload_failure = 403

        result = worker.handler(
            job(), editor_factory=fake_editor_factory([]), session=session
        )
        assert result["error"]["code"] == "upload_failed"


class TestFluxFamily:
    """Candidates 4 and 5 of specs/007-dataset-start-latency. FLUX names its components
    differently from Qwen and takes its instruction differently, so the routing is what
    these pin — the pipelines themselves need a GPU."""

    KONTEXT = ["flux-kontext-dev-int8", "flux-kontext-dev-nf4"]

    @pytest.mark.parametrize("alias", KONTEXT + ["flux-krea-dev-nf4"])
    def test_flux_aliases_resolve_to_a_flux_pipeline(self, alias):
        plan = worker.plan_load(alias, vram_gb=L40S_GIB)
        assert plan.pipeline_class.startswith("flux")

    def test_qwen_aliases_are_untouched_by_the_flux_addition(self):
        plan = worker.plan_load("qwen-image-edit-2511-fp8", vram_gb=L40S_GIB)
        assert plan.pipeline_class == "qwen-edit"
        assert plan.resident_vram_gb == pytest.approx(20.7)

    def test_kontext_reaches_a_lower_memory_floor_than_qwen_at_the_same_scheme(self):
        # 23.8 GB of transformer against Qwen's 40.9 — the reason Kontext is a genuine
        # 24 GB-class candidate at int8, where Qwen needs 48.
        kontext = worker.plan_load("flux-kontext-dev-int8", vram_gb=L40S_GIB)
        qwen = worker.plan_load("qwen-image-edit-2511-int8", vram_gb=L40S_GIB)
        assert kontext.required_vram_gb < qwen.required_vram_gb
        # transformer 23.8/2 + VAE 0.25, plus FLUX's 9.77 GB of encoders, which fit beside it.
        assert kontext.resident_vram_gb == pytest.approx(12.15 + 9.77, abs=0.05)

    def test_krea_routes_to_the_text_to_image_pipeline_not_the_edit_one(self):
        # The distinction the whole candidate exists to record: Krea is FluxPipeline,
        # which has no image conditioning, so it cannot serve an instruction edit.
        assert worker.plan_load("flux-krea-dev-nf4", vram_gb=L40S_GIB).pipeline_class == "flux"
        assert worker.plan_load("flux-kontext-dev-nf4", vram_gb=L40S_GIB).pipeline_class == (
            "flux-kontext"
        )

    def test_flux_loads_two_text_encoders_and_qwen_one(self):
        assert worker.load_steps_for("flux-kontext") == (
            "transformer", "text_encoder", "text_encoder_2", "vae", "pipeline",
        )
        assert worker.load_steps_for("qwen-edit") == (
            "transformer", "text_encoder", "vae", "pipeline",
        )

    def test_assemble_runs_the_flux_step_order(self):
        recorder = Recorder()
        loaders = dict(fake_loaders())
        loaders["text_encoder_2"] = lambda plan, parts: "text_encoder_2"
        loaders["pipeline"] = lambda plan, parts: {"parts": dict(parts)}
        pipeline = worker.assemble(
            worker.plan_load("flux-kontext-dev-nf4", vram_gb=L40S_GIB), recorder, loaders
        )
        assert recorder.phases == [
            "load:transformer", "load:text_encoder", "load:text_encoder_2",
            "load:vae", "load:pipeline",
        ]
        assert "text_encoder_2" in pipeline["parts"]

    def test_the_pipeline_family_rides_along_on_the_load_posts(self):
        plan = worker.plan_load("flux-kontext-dev-nf4", vram_gb=L40S_GIB)
        assert worker._plan_metrics(plan)["pipeline_class"] == "flux-kontext"

    @pytest.mark.parametrize("alias", KONTEXT)
    def test_kontext_at_nf4_fits_a_24gb_card(self, alias):
        device = card("NVIDIA RTX A5000")
        plan = worker.plan_load(alias, vram_gb=device.total_vram_gb, device=device)
        if plan.quantisation == "nf4":
            worker.check_device_can_run(plan, device)


class TestNf4KeepsSensitiveModulesPrecise:
    """A 20B diffusion transformer has no error correction: a shifted noise estimate at
    step N is the latent for N+1, so 4-bit rounding error compounds over every step.
    Quantising all of it turned the whole frame into a mosaic and lost the instruction."""

    def test_the_conditioning_and_output_layers_are_named(self):
        for module in ("time_text_embed", "img_in", "norm_out", "proj_out", "img_mod", "txt_mod"):
            assert module in worker.NF4_KEEP_PRECISE

    def test_the_skip_list_is_not_silently_empty(self):
        # The failure mode this guards is a config that looks configured and skips nothing.
        assert len(worker.NF4_KEEP_PRECISE) >= 6

    def test_only_nf4_carries_the_skip_list(self):
        # fp8 and int8 are far less lossy and were visually clean quantising everything;
        # widening the skips to them would change a second variable for no observed reason.
        assert worker.QUANTISATIONS["nf4"][0] == 4.0
        assert worker.QUANTISATIONS["int8"][0] == 2.0


class TestKreaCannotEdit:
    """Krea is text-to-image. It is in the candidate set so its inability to serve this
    step is observed rather than assumed, and it is run in the way that shows why."""

    def test_krea_routes_to_the_plain_text_to_image_pipeline(self):
        assert worker.plan_load("flux-krea-dev-nf4", vram_gb=L40S_GIB).pipeline_class == "flux"

    def test_kontext_is_the_only_flux_alias_that_edits(self):
        editing = [a for a, s in worker.MODEL_SPECS.items() if s.pipeline_class == "flux-kontext"]
        assert sorted(editing) == ["flux-kontext-dev-int8", "flux-kontext-dev-nf4"]


class TestModelCache:
    def test_a_cached_repo_resolves_to_the_snapshot_main_points_at(self, tmp_path):
        folder = tmp_path / "models--Qwen--Qwen-Image-Edit-2511"
        (folder / "snapshots" / "old").mkdir(parents=True)
        (folder / "snapshots" / "abc123").mkdir()
        (folder / "refs").mkdir()
        (folder / "refs" / "main").write_text("abc123\n")
        snapshot = worker.cached_snapshot("Qwen/Qwen-Image-Edit-2511", tmp_path)
        assert snapshot == str(folder / "snapshots" / "abc123")

    def test_a_snapshot_without_a_main_ref_is_still_used(self, tmp_path):
        snapshot_dir = tmp_path / "models--Qwen--Qwen-Image-Edit-2511" / "snapshots" / "abc123"
        snapshot_dir.mkdir(parents=True)
        snapshot = worker.cached_snapshot("Qwen/Qwen-Image-Edit-2511", tmp_path)
        assert snapshot == str(snapshot_dir)

    def test_with_no_cache_the_repo_is_downloaded_as_before(self, tmp_path):
        assert worker.cached_snapshot("Qwen/Qwen-Image-Edit-2511", tmp_path) is None

