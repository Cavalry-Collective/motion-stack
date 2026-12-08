from __future__ import annotations

import sys
from types import SimpleNamespace

import pytest

from conftest import FakeImage, FakeSession, load_worker

worker = load_worker("preview-render")

LORA_URL = "https://blob.example/mei_v1_sdxl.safetensors"
CHECKPOINT_URL = "https://blob.example/base.safetensors"
SDXL_REPO = "stabilityai/stable-diffusion-xl-base-1.0"
KREA_REPO = "black-forest-labs/FLUX.1-Krea-dev"
# The three card sizes the widened pool makes interesting: one that holds an SDXL preview
# but not a FLUX one, one that holds a FLUX preview only with its T5 parked, and one that
# holds either.
SMALL_CARD_GIB = 23.6
MID_CARD_GIB = 39.5
LARGE_CARD_GIB = 44.4


def job(**overrides):
    job_input = {
        "family": "sdxl",
        "base_checkpoint": {"id": "sdxl-1.0", "hf_repo": SDXL_REPO},
        "lora_url": LORA_URL,
        "renders": [
            {"prompt": "mei_person, portrait", "lora_weight": 0.6, "seed": 1},
            {"prompt": "mei_person, portrait", "lora_weight": 0.8, "seed": 1},
            {"prompt": "mei_person, portrait", "lora_weight": 1.0, "seed": 1},
        ],
        "upload": {
            "kind": "vercel-blob-client-token",
            "token": "vercel_blob_client_st0re_abc",
            "prefix": "workflows/w1/preview",
        },
        "progress_url": "https://studio.example/progress",
        "progress_secret": "s3cret",
    }
    job_input.update(overrides)
    return {"id": "job-9", "input": job_input}


def plan(family, checkpoint="repo/id", is_local=False, vram_gib=None):
    return worker.plan_load(
        family, checkpoint, is_local,
        vram_gib=LARGE_CARD_GIB if vram_gib is None else vram_gib,
    )


def card(name="NVIDIA L40S", vram_gib=LARGE_CARD_GIB, compute_capability=8.9):
    return worker.DeviceCapacity(name, vram_gib, compute_capability)


def fake_renderer_factory(calls):
    """Stands in for the GPU load, but drives the real `assemble`, so the phase trail a
    job reports is the production sequence rather than one the fake made up."""

    def factory(family, checkpoint, is_local, lora_path, progress):
        calls.append(("load", family, checkpoint, is_local, lora_path))
        worker.assemble(
            plan(family, checkpoint, is_local),
            lora_path,
            progress,
            fake_loaders(),
        )

        def renderer(params):
            calls.append(("render", params["lora_weight"], params["seed"]))
            return FakeImage()

        return renderer

    return factory


def fake_loaders():
    return {
        "text_encoder_2": lambda plan, lora_path, parts: "parked-t5",
        "pipeline": lambda plan, lora_path, parts: {
            "plan": plan,
            "text_encoder_2": parts.get("text_encoder_2"),
        },
        "lora": lambda plan, lora_path, parts: {**parts["pipeline"], "lora": lora_path},
    }


def fake_pipeline_loaders(loaded):
    """Loaders whose product looks enough like a diffusers pipeline for `build_renderer`
    to finish, and that record which of them ran — so a test can show the capacity guard
    fired before any weight was fetched."""
    pipeline = SimpleNamespace(scheduler=SimpleNamespace(config={}))

    def record(step, value):
        loaded.append(step)
        return value

    return {
        "text_encoder_2": lambda plan, lora_path, parts: record("text_encoder_2", None),
        "pipeline": lambda plan, lora_path, parts: record("pipeline", pipeline),
        "lora": lambda plan, lora_path, parts: record("lora", pipeline),
    }


class Recorder:
    """A ProgressReporter with only the method the load path uses."""

    def __init__(self):
        self.phases = []
        self.metrics = []

    def post(self, phase, **kwargs):
        self.phases.append(phase)
        self.metrics.append(kwargs.get("metrics") or {})
        return True


def session_with_assets():
    return FakeSession(downloads={LORA_URL: b"lora", CHECKPOINT_URL: b"ckpt"})


class TestHappyPath:
    def test_loads_once_and_renders_the_weight_sweep(self):
        calls = []
        session = session_with_assets()

        result = worker.handler(
            job(), renderer_factory=fake_renderer_factory(calls), session=session
        )

        assert [call[0] for call in calls] == ["load", "render", "render", "render"]
        assert [call[1] for call in calls[1:]] == [0.6, 0.8, 1.0]
        assert [render["lora_weight"] for render in result["renders"]] == [0.6, 0.8, 1.0]
        assert [render["pathname"] for render in result["renders"]] == [
            "workflows/w1/preview/job-9_01.png",
            "workflows/w1/preview/job-9_02.png",
            "workflows/w1/preview/job-9_03.png",
        ]
        assert all(render["seed"] == 1 for render in result["renders"])
        assert set(result["timings"]) == {"load_s", "render_s"}

    def test_applies_family_defaults_and_echoes_them(self):
        result = worker.handler(
            job(renders=[{"prompt": "mei_person", "lora_weight": 1.0}]),
            renderer_factory=fake_renderer_factory([]),
            session=session_with_assets(),
        )
        effective = result["params"]["renders"][0]
        assert effective["sampler"] == "dpmpp_2m_karras"
        assert effective["cfg"] == 7.0
        assert effective["steps"] == 30
        assert isinstance(effective["seed"], int)

    def test_flux_defaults_differ_from_sdxl(self):
        result = worker.handler(
            job(
                family="flux",
                base_checkpoint={"id": "flux-dev", "hf_repo": "black-forest-labs/FLUX.1-dev"},
                renders=[{"prompt": "mei_person", "lora_weight": 1.0}],
            ),
            renderer_factory=fake_renderer_factory([]),
            session=session_with_assets(),
        )
        effective = result["params"]["renders"][0]
        assert effective["sampler"] == "flowmatch"
        assert effective["cfg"] == 3.5

    def test_downloads_a_checkpoint_given_by_url(self):
        calls = []
        worker.handler(
            job(base_checkpoint={"id": "custom", "url": CHECKPOINT_URL}),
            renderer_factory=fake_renderer_factory(calls),
            session=session_with_assets(),
        )
        _, _, checkpoint, is_local, _ = calls[0]
        assert is_local is True
        assert checkpoint.endswith("custom.safetensors")

    def test_a_warm_worker_reuses_the_checkpoint_and_lora_it_downloaded(self):
        session = session_with_assets()
        for _ in range(2):
            worker.handler(
                job(base_checkpoint={"id": "custom", "url": CHECKPOINT_URL}),
                renderer_factory=fake_renderer_factory([]),
                session=session,
            )
        fetched = [
            call[1] for call in session.requests if isinstance(call, tuple) and call[0] == "GET"
        ]
        assert sorted(fetched) == sorted([CHECKPOINT_URL, LORA_URL])

    def test_posts_progress_per_render(self):
        session = session_with_assets()
        worker.handler(job(), renderer_factory=fake_renderer_factory([]), session=session)

        render_updates = [p["body"] for p in session.posts if p["body"]["phase"] == "render"]
        # One per render, then a closing post that carries what the job actually peaked at.
        assert [(u["step"], u["total"]) for u in render_updates] == [
            (1, 3), (2, 3), (3, 3), (3, 3),
        ]

    def test_posts_a_load_phase_per_load_step(self):
        session = session_with_assets()
        worker.handler(job(), renderer_factory=fake_renderer_factory([]), session=session)

        phases = [post["body"]["phase"] for post in session.posts]
        # The `load:` steps sit inside "load", so a worker killed while building the
        # pipeline is localised by its last post.
        assert phases[:5] == ["start", "download", "load", "load:pipeline", "load:lora"]


class TestKreaFamily:
    """FLUX.1-Krea-dev is FLUX.1-dev's architecture and weight set, so every figure and
    every branch that says "flux" has to say "krea" too. It was refused at input
    validation before a GPU was ever rented."""

    def test_a_krea_job_is_accepted_and_takes_the_flux_defaults(self):
        result = worker.handler(
            job(
                family="krea",
                base_checkpoint={"id": "flux-1-krea-dev", "hf_repo": KREA_REPO},
                renders=[{"prompt": "mei_person", "lora_weight": 1.0}],
            ),
            renderer_factory=fake_renderer_factory([]),
            session=session_with_assets(),
        )
        effective = result["params"]["renders"][0]
        assert effective["sampler"] == "flowmatch"
        assert effective["cfg"] == 3.5
        assert effective["steps"] == 28

    @pytest.mark.parametrize("is_local", [False, True])
    def test_a_krea_plan_matches_the_flux_plan(self, is_local):
        krea = plan("krea", KREA_REPO, is_local)
        flux = plan("flux", KREA_REPO, is_local)
        assert krea.park_text_encoder_2 == flux.park_text_encoder_2
        assert krea.resident_vram_gib == flux.resident_vram_gib
        assert krea.required_vram_gib == flux.required_vram_gib
        assert krea.host_ram_peak_gb == flux.host_ram_peak_gb
        assert krea.device_map == flux.device_map

    def test_krea_loads_its_t5_as_its_own_step_exactly_as_flux_does(self):
        assert worker.load_steps(plan("krea")) == ("text_encoder_2", "pipeline", "lora")

    def test_an_unsupported_family_is_refused_naming_the_supported_list(self):
        result = worker.handler(
            job(family="h3"),
            renderer_factory=fake_renderer_factory([]),
            session=session_with_assets(),
        )
        assert result["error"]["code"] == "invalid_input"
        for family in ("sdxl", "flux", "krea"):
            assert family in result["error"]["message"]


class TestReadDeviceCapacity:
    def test_a_machine_with_no_cuda_reports_no_capability_rather_than_raising(self):
        # Every test run is this case, and so is any local smoke run.
        device = worker.read_device_capacity()
        assert device.is_real_gpu is False
        assert device.compute_capability is None
        assert device.total_vram_gib == worker.FALLBACK_VRAM_GIB

    def test_a_probe_that_blows_up_is_still_answerable(self, monkeypatch):
        # A driver that errors must not fail the job before it starts; the guard below
        # simply cannot fire, which is the position the worker was in before.
        import builtins

        real_import = builtins.__import__

        def explode(name, *args, **kwargs):
            if name == "torch":
                raise RuntimeError("no driver")
            return real_import(name, *args, **kwargs)

        monkeypatch.setattr(builtins, "__import__", explode)
        assert worker.read_device_capacity().is_real_gpu is False

    def test_it_reports_what_the_allocator_can_reach_not_what_the_driver_owns(
        self, monkeypatch
    ):
        # `total_memory` counts memory the driver has already reserved and reads high; a
        # load plan has to be budgeted against what `mem_get_info` says is reachable.
        reachable = int(44.4 * 1024**3)
        owned = int(48.0 * 1024**3)
        fake_torch = SimpleNamespace(
            cuda=SimpleNamespace(
                is_available=lambda: True,
                mem_get_info=lambda: (reachable, reachable),
                get_device_capability=lambda: (8, 9),
                get_device_name=lambda: "NVIDIA L40S",
                get_device_properties=lambda *_: SimpleNamespace(total_memory=owned),
            )
        )
        monkeypatch.setitem(sys.modules, "torch", fake_torch)

        device = worker.read_device_capacity()

        assert device.name == "NVIDIA L40S"
        assert device.compute_capability == 8.9
        assert device.total_vram_gib == pytest.approx(44.4, abs=0.01)


class TestLoadPlan:
    """FLUX carries both of the hazards qwen-image-edit hit: a 23.8 GB transformer that
    must not pass through host RAM, and a weight set that would not leave the card enough
    room to denoise. These pin the arithmetic; the loaders need a GPU."""

    def test_a_baked_repo_is_placed_as_it_loads(self):
        assert plan("flux", KREA_REPO).device_map == "cuda"
        # One shard at a time, plus the T5 parked on the host — not all 33.7 GB. Host RAM
        # is the one budget still in decimal GB, because that is what the blobs weigh.
        assert plan("flux", KREA_REPO).host_ram_peak_gb == pytest.approx(19.5)

    def test_flux_parks_its_t5_and_clears_the_inference_budget(self):
        parked = plan("flux")
        assert parked.park_text_encoder_2 is True
        assert parked.resident_vram_gib == pytest.approx(22.54)
        assert parked.inference_headroom_gib == pytest.approx(21.86)
        assert parked.fits_inference is True

    def test_parking_the_t5_is_what_brings_a_smaller_card_into_reach(self):
        # The single-file path cannot take the checkpoint apart, so its T5 stays on the
        # card and it needs a strictly larger one. Widening the pool by a card class is
        # what parking buys.
        assert plan("flux", is_local=True).required_vram_gib > MID_CARD_GIB
        assert plan("flux").required_vram_gib < MID_CARD_GIB

    def test_sdxl_was_never_close_and_is_left_alone(self):
        sdxl = plan("sdxl")
        assert sdxl.park_text_encoder_2 is False
        assert sdxl.fits_inference is True
        assert sdxl.inference_headroom_gib == pytest.approx(37.88)

    def test_a_downloaded_single_file_keeps_the_documented_to_cuda_path(self):
        single_file = plan("sdxl", "/tmp/base.safetensors", is_local=True)
        assert single_file.device_map is None
        assert single_file.park_text_encoder_2 is False
        assert single_file.host_ram_peak_gb == worker.FAMILY_WEIGHTS_GB["sdxl"]

    @pytest.mark.parametrize("family", ["sdxl", "flux", "krea"])
    def test_no_repo_load_ever_plans_to_hold_the_whole_model_in_host_ram(self, family):
        assert plan(family).host_ram_peak_gb < worker.FAMILY_WEIGHTS_GB["flux"]

    def test_the_recorded_weights_stay_in_the_decimal_gb_the_blobs_are_measured_in(self):
        # Converting the table itself would silently change what host RAM is budgeted in.
        assert worker.FAMILY_WEIGHTS_GB["sdxl"] == 7.0
        assert worker.FAMILY_WEIGHTS_GB["flux"] == 33.7


class TestRequiredCapacity:
    """Hugging Face blob sizes are decimal GB and a card's capacity is GiB. Budgeting one
    against the other overstated residency by 7.4%, which is a whole card class."""

    @pytest.mark.parametrize(
        "family, is_local, resident, required",
        [
            ("sdxl", False, 6.52, 17.52),
            ("flux", False, 22.54, 33.54),
            ("flux", True, 31.39, 42.39),
            ("krea", False, 22.54, 33.54),
            ("krea", True, 31.39, 42.39),
        ],
    )
    def test_residency_and_requirement_per_family_and_load_path(
        self, family, is_local, resident, required
    ):
        sized = plan(family, is_local=is_local)
        assert sized.resident_vram_gib == pytest.approx(resident)
        assert sized.required_vram_gib == pytest.approx(required)

    def test_the_requirement_is_residency_plus_the_activation_reserve(self):
        sized = plan("flux")
        assert sized.required_vram_gib == pytest.approx(
            sized.resident_vram_gib + worker.ACTIVATION_HEADROOM_GIB
        )

    def test_the_plan_is_sized_against_the_card_it_was_given(self):
        assert plan("sdxl", vram_gib=SMALL_CARD_GIB).inference_headroom_gib == pytest.approx(
            SMALL_CARD_GIB - 6.52
        )

    def test_the_card_must_be_named_rather_than_assumed(self):
        with pytest.raises(TypeError):
            worker.plan_load("sdxl", "repo/id", False)


class TestCapacityGuard:
    """Refused before a weight is fetched, and refused as a successful job carrying an
    error — RunPod retries a raised failure, and a retry onto the same card burns a second
    rental to fail identically."""

    def test_a_card_too_small_is_refused_naming_the_family_the_need_and_the_card(self):
        device = card("NVIDIA RTX A5000", SMALL_CARD_GIB)
        sized = worker.plan_load(
            "flux", "repo/id", False, vram_gib=device.total_vram_gib, device=device
        )

        with pytest.raises(worker.InputError) as refusal:
            worker.check_device_can_run(sized, device)

        message = str(refusal.value)
        assert "flux" in message
        assert "33.54" in message
        assert "22.54" in message
        assert "11.0" in message
        assert "NVIDIA RTX A5000" in message
        assert str(SMALL_CARD_GIB) in message

    def test_a_card_that_holds_the_plan_is_admitted(self):
        device = card("NVIDIA L40S", LARGE_CARD_GIB)
        sized = worker.plan_load(
            "flux", "repo/id", False, vram_gib=device.total_vram_gib, device=device
        )
        worker.check_device_can_run(sized, device)

    def test_off_gpu_the_guard_has_no_opinion(self):
        # Nothing is loaded there anyway, and a probe that could not answer must not
        # invent a refusal.
        device = worker.DeviceCapacity("cpu", 8.0, None)
        worker.check_device_can_run(plan("flux", vram_gib=8.0), device)

    def test_sdxl_is_not_refused_on_a_card_that_holds_sdxl_but_not_flux(self):
        # FR-017: each job is sized against its own requirement. 23.6 GiB holds SDXL's
        # 17.52 and not FLUX's 33.54.
        device = card("NVIDIA RTX A5000", SMALL_CARD_GIB)
        sdxl = worker.plan_load(
            "sdxl", "repo/id", False, vram_gib=device.total_vram_gib, device=device
        )
        flux = worker.plan_load(
            "flux", "repo/id", False, vram_gib=device.total_vram_gib, device=device
        )

        worker.check_device_can_run(sdxl, device)
        with pytest.raises(worker.InputError):
            worker.check_device_can_run(flux, device)

    def test_krea_is_refused_and_admitted_on_exactly_the_cards_flux_is(self):
        small = card("NVIDIA RTX A5000", SMALL_CARD_GIB)
        large = card("NVIDIA L40S", LARGE_CARD_GIB)

        with pytest.raises(worker.InputError):
            worker.check_device_can_run(plan("krea", vram_gib=SMALL_CARD_GIB), small)
        worker.check_device_can_run(plan("krea", vram_gib=LARGE_CARD_GIB), large)

    def test_a_single_file_flux_refusal_offers_the_repo_path(self):
        # A checkpoint given by URL is one blob, so its T5 cannot be parked: it needs
        # 42.39 GiB where the same model as an `hf_repo` needs 33.54.
        device = card("NVIDIA A100-SXM4-40GB", MID_CARD_GIB)
        sized = worker.plan_load(
            "flux", "/tmp/base.safetensors", True,
            vram_gib=device.total_vram_gib, device=device,
        )

        with pytest.raises(worker.InputError) as refusal:
            worker.check_device_can_run(sized, device)

        assert "hf_repo" in str(refusal.value)


class TestBuildRendererRefusesBeforeFetching:
    def test_no_loader_runs_when_the_card_cannot_hold_the_plan(self, monkeypatch):
        monkeypatch.setattr(
            worker, "read_device_capacity",
            lambda: card("NVIDIA RTX A5000", SMALL_CARD_GIB),
        )
        loaded = []

        with pytest.raises(worker.InputError):
            worker.build_renderer(
                "flux", "repo/id", False, "/tmp/lora", Recorder(),
                loaders=fake_pipeline_loaders(loaded),
            )

        assert loaded == []

    def test_the_same_card_still_serves_sdxl(self, monkeypatch):
        monkeypatch.setattr(
            worker, "read_device_capacity",
            lambda: card("NVIDIA RTX A5000", SMALL_CARD_GIB),
        )
        loaded = []

        worker.build_renderer(
            "sdxl", "repo/id", False, "/tmp/lora", Recorder(),
            loaders=fake_pipeline_loaders(loaded),
        )

        assert loaded == ["pipeline", "lora"]

    def test_a_refusal_comes_back_as_a_job_carrying_an_error(self, monkeypatch):
        monkeypatch.setattr(
            worker, "read_device_capacity",
            lambda: card("NVIDIA RTX A5000", SMALL_CARD_GIB),
        )

        def factory(family, checkpoint, is_local, lora_path, progress):
            return worker.build_renderer(
                family, checkpoint, is_local, lora_path, progress,
                loaders=fake_pipeline_loaders([]),
            )

        result = worker.handler(
            job(family="flux", base_checkpoint={"id": "flux-dev", "hf_repo": "bfl/flux"}),
            renderer_factory=factory,
            session=session_with_assets(),
        )

        assert result["error"]["code"] == "invalid_input"
        assert "NVIDIA RTX A5000" in result["error"]["message"]


class TestPlanMetrics:
    def test_every_load_post_carries_the_plan_and_the_card_it_was_sized_against(self):
        device = card("NVIDIA L40S", LARGE_CARD_GIB)
        sized = worker.plan_load(
            "flux", "repo/id", False, vram_gib=device.total_vram_gib, device=device
        )

        metrics = worker._plan_metrics(sized)

        assert metrics["device_name"] == "NVIDIA L40S"
        assert metrics["device_vram_gib"] == pytest.approx(LARGE_CARD_GIB)
        assert metrics["device_compute_capability"] == 8.9
        assert metrics["required_vram_gib"] == pytest.approx(33.54)
        # Additive only: the four keys already in the trail keep their names.
        assert metrics["vram_gb"] == pytest.approx(22.54)
        assert metrics["headroom_gb"] == pytest.approx(21.86)
        assert metrics["fits_inference"] is True
        assert metrics["parked_text_encoder_2"] is True

    def test_an_unmeasured_peak_is_absent_rather_than_zero(self):
        # Off-GPU there is nothing to report, and a reported zero would be taken as a
        # measurement when the reserve is next revisited.
        assert worker._peak_memory_metrics() == {}


class TestLoadSteps:
    def test_flux_loads_its_t5_as_a_step_of_its_own(self):
        assert worker.load_steps(plan("flux")) == ("text_encoder_2", "pipeline", "lora")

    def test_sdxl_does_not_announce_a_step_it_never_runs(self):
        assert worker.load_steps(plan("sdxl")) == ("pipeline", "lora")


class TestAssemble:
    def test_posts_a_phase_per_step_in_order(self):
        recorder = Recorder()
        worker.assemble(plan("flux"), "/tmp/lora", recorder, fake_loaders())
        assert recorder.phases == ["load:text_encoder_2", "load:pipeline", "load:lora"]

    def test_sdxl_posts_only_the_steps_it_runs(self):
        recorder = Recorder()
        worker.assemble(plan("sdxl"), "/tmp/lora", recorder, fake_loaders())
        assert recorder.phases == ["load:pipeline", "load:lora"]

    def test_each_step_receives_what_the_ones_before_it_loaded(self):
        built = worker.assemble(plan("flux"), "/tmp/lora", Recorder(), fake_loaders())
        assert built["lora"] == "/tmp/lora"
        assert built["plan"].family == "flux"
        # The parked encoder reaches the pipeline rather than being loaded twice.
        assert built["text_encoder_2"] == "parked-t5"


class TestFailures:
    @pytest.mark.parametrize(
        "overrides, expected",
        [
            ({"family": "sd15"}, "family"),
            ({"renders": []}, "renders"),
            ({"renders": [{"prompt": "x", "lora_weight": 1.0}] * 13}, "at most 12"),
            ({"renders": [{"prompt": "x", "lora_weight": 3.0}]}, "lora_weight"),
            ({"renders": [{"prompt": "x", "sampler": "flowmatch"}]}, "sampler"),
            ({"base_checkpoint": {"id": "x"}}, "base_checkpoint"),
            ({"lora_url": "ftp://nope"}, "lora_url"),
        ],
    )
    def test_invalid_input_is_reported_without_crashing(self, overrides, expected):
        result = worker.handler(
            job(**overrides),
            renderer_factory=fake_renderer_factory([]),
            session=session_with_assets(),
        )
        assert result["error"]["code"] == "invalid_input"
        assert expected in result["error"]["message"]

    def test_an_unreachable_lora_fails_the_job_as_download_failed(self):
        result = worker.handler(
            job(), renderer_factory=fake_renderer_factory([]), session=FakeSession()
        )
        assert result["error"]["code"] == "download_failed"

    def test_a_pipeline_crash_is_reported_as_render_failed(self):
        def exploding_factory(family, checkpoint, is_local, lora_path, progress):
            def renderer(params):
                raise RuntimeError("CUDA out of memory")

            return renderer

        result = worker.handler(
            job(), renderer_factory=exploding_factory, session=session_with_assets()
        )
        assert result["error"]["code"] == "render_failed"
        assert "CUDA out of memory" in result["error"]["message"]

    def test_a_rejected_upload_is_reported_as_upload_failed(self):
        session = session_with_assets()
        session.upload_failure = 403

        result = worker.handler(
            job(), renderer_factory=fake_renderer_factory([]), session=session
        )
        assert result["error"]["code"] == "upload_failed"


class TestGatedRepoRefusal:
    """A gated checkpoint the token cannot reach must not read as a GPU fault.

    Both FLUX checkpoints are gated. Before this, an unaccepted licence surfaced as the
    handler's generic `render_failed`, which points an operator at the card instead of at
    the token (spec 008, FR-019).
    """

    class FakeResponse:
        def __init__(self, status_code):
            self.status_code = status_code

    class FakeHubError(Exception):
        """Stands in for huggingface_hub's GatedRepoError, which the test environment
        does not install. Only its `.response.status_code` is load-bearing."""

        def __init__(self, status_code):
            super().__init__(f"{status_code} Client Error")
            self.response = TestGatedRepoRefusal.FakeResponse(status_code)

    @pytest.mark.parametrize("status", [401, 403])
    def test_an_access_refusal_names_the_repository_and_the_cause(self, status):
        message = worker.access_refusal_message(
            self.FakeHubError(status), "black-forest-labs/FLUX.1-Krea-dev"
        )
        assert message is not None
        assert "black-forest-labs/FLUX.1-Krea-dev" in message
        assert str(status) in message
        assert "HF_TOKEN" in message

    @pytest.mark.parametrize("status", [404, 500, 503])
    def test_another_http_failure_is_left_alone(self, status):
        """A 500 is the Hub being down and a 404 is a bad repo id. Reporting either as a
        credential problem would send the operator to the wrong place."""
        assert worker.access_refusal_message(self.FakeHubError(status), "repo/id") is None

    def test_a_failure_with_no_response_is_left_alone(self):
        """CUDA faults, OOM and everything else carry no HTTP response."""
        assert worker.access_refusal_message(RuntimeError("CUDA out of memory"), "repo/id") is None

    def test_assemble_reports_a_refusal_as_a_download_failure(self):
        """`download_failed` rather than the render fallback: nothing rendered, and the
        cause is a credential the operator can fix."""
        from lorastudio_common import DownloadError

        def refusing_loader(plan, lora_path, parts):
            raise self.FakeHubError(403)

        plan = worker.plan_load("krea", "black-forest-labs/FLUX.1-Krea-dev", False, vram_gib=44.4)
        with pytest.raises(DownloadError) as refusal:
            worker.assemble(plan, "/tmp/lora", Recorder(), dict.fromkeys(
                worker.load_steps(plan), refusing_loader
            ))
        assert "black-forest-labs/FLUX.1-Krea-dev" in str(refusal.value)
        assert "403" in str(refusal.value)

    def test_an_unrelated_load_failure_still_propagates_unchanged(self):
        """The classifier must not swallow the failure it does not recognise."""
        def exploding_loader(plan, lora_path, parts):
            raise RuntimeError("CUDA error: device-side assert triggered")

        plan = worker.plan_load("sdxl", "repo/id", False, vram_gib=44.4)
        with pytest.raises(RuntimeError, match="device-side assert"):
            worker.assemble(plan, "/tmp/lora", Recorder(), dict.fromkeys(
                worker.load_steps(plan), exploding_loader
            ))
