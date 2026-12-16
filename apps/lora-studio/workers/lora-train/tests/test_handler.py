from __future__ import annotations

from pathlib import Path

import pytest
import yaml

from conftest import FakeSession, load_worker

worker = load_worker("lora-train")

DATASET_URL = "https://blob.example/dataset.zip"
CHECKPOINT_URL = "https://blob.example/base.safetensors"
SDXL_REPO = "stabilityai/stable-diffusion-xl-base-1.0"


def job(**overrides):
    job_input = {
        "dataset_zip_url": DATASET_URL,
        "family": "sdxl",
        "base_checkpoint": {"id": "sdxl-1.0", "hf_repo": SDXL_REPO},
        "trigger_word": "mei_person",
        "output_name": "mei_character_v1_sdxl",
        "params": {"epochs": 4, "repeats": 2, "save_every": 2},
        "upload": {
            "kind": "vercel-blob-client-token",
            "token": "vercel_blob_client_st0re_abc",
            "prefix": "workflows/w1/runs/r1",
        },
        "progress_url": "https://studio.example/progress",
        "progress_secret": "s3cret",
    }
    job_input.update(overrides)
    return {"id": "job-7", "input": job_input}


def session_with_dataset(dataset_zip, count=3):
    return FakeSession(
        downloads={
            DATASET_URL: Path(dataset_zip(count=count)).read_bytes(),
            CHECKPOINT_URL: b"checkpoint-bytes",
        }
    )


def fake_trainer(*, saves=(4, 8), samples=1, fail=False, record=None):
    """Stands in for `python run.py <config>`: emits tqdm-shaped lines and writes the
    checkpoints ai-toolkit would have written."""

    def trainer(config_path, env):
        config = yaml.safe_load(Path(config_path).read_text())
        process = config["config"]["process"][0]
        name = config["config"]["name"]
        save_root = Path(process["training_folder"]) / name
        save_root.mkdir(parents=True, exist_ok=True)
        if record is not None:
            record.append({"config": config, "env": env})

        total = process["train"]["steps"]
        samples_dir = save_root / "samples"
        sample = process.get("sample") or {}

        def write_samples(step):
            # ai-toolkit's naming: `<time>__<step>_<index>.jpg`, one file per sample item.
            samples_dir.mkdir(exist_ok=True)
            for index in range(len(sample["samples"])):
                name = f"{1700000000000 + step}__{step:09d}_{index}.jpg"
                (samples_dir / name).write_bytes(b"jpg")

        for step in range(1, total + 1):
            yield (
                f" {step * 100 // total}%|##  | {step}/{total} "
                f"[00:10<00:20, lr: 1.0e-04 loss: 0.{step:03d}e-01]\r"
            )
            if step in saves:
                (save_root / f"{name}_{step:09d}.safetensors").write_bytes(b"lora")
            if sample.get("samples") and step < total and step % sample["sample_every"] == 0:
                write_samples(step)
        if fail:
            raise worker.TrainingError("ai-toolkit exited with code 1")
        (save_root / f"{name}.safetensors").write_bytes(b"final-lora")
        if sample.get("samples"):
            write_samples(total)
        else:
            samples_dir.mkdir(exist_ok=True)
            for index in range(samples):
                (samples_dir / f"sample_{index}.jpg").write_bytes(b"jpg")

    return trainer


class TestSchedule:
    def test_translates_epochs_into_optimiser_steps(self):
        schedule = worker.training_schedule(
            {"repeats": 10, "batch_size": 2, "epochs": 5, "save_every": 1}, image_count=30
        )
        assert schedule["steps_per_epoch"] == 150
        assert schedule["total_steps"] == 750
        assert schedule["save_every_steps"] == 150
        assert schedule["expected_saves"] == 5

    def test_rounds_a_partial_batch_up_so_every_image_is_seen(self):
        schedule = worker.training_schedule(
            {"repeats": 1, "batch_size": 4, "epochs": 1, "save_every": 1}, image_count=30
        )
        assert schedule["steps_per_epoch"] == 8


class TestBuildConfig:
    def config(self, family="sdxl", **params):
        merged = {**worker.FAMILY_DEFAULTS[family], "sample_prompt": None, **params}
        return worker.build_config(
            family,
            merged,
            name="mei_v1",
            base_model="stabilityai/stable-diffusion-xl-base-1.0",
            dataset_dir="/tmp/dataset/images",
            output_dir="/tmp/output",
            image_count=30,
            seed=42,
        )

    def test_shapes_an_ai_toolkit_job(self):
        config = self.config()
        assert config["job"] == "extension"
        process = config["config"]["process"][0]
        assert process["type"] == "sd_trainer"
        assert process["training_folder"] == "/tmp/output"
        assert process["device"] == "cuda:0"

    def test_maps_contract_params_onto_ai_toolkit_keys(self):
        process = self.config(
            network_dim=48, alpha=24, lr=5e-5, batch_size=2, scheduler="cosine",
            optimizer="adamw", precision="fp16", repeats=5, resolution=768,
        )["config"]["process"][0]

        assert process["network"] == {"type": "lora", "linear": 48, "linear_alpha": 24}
        assert process["train"]["lr"] == 5e-5
        assert process["train"]["batch_size"] == 2
        assert process["train"]["lr_scheduler"] == "cosine"
        assert process["train"]["optimizer"] == "adamw"
        assert process["train"]["dtype"] == "fp16"
        dataset = process["datasets"][0]
        assert dataset["folder_path"] == "/tmp/dataset/images"
        assert dataset["caption_ext"] == "txt"
        assert dataset["num_repeats"] == 5
        assert dataset["resolution"] == [768]

    def test_save_every_is_expressed_in_steps_and_nothing_is_pruned(self):
        process = self.config(epochs=10, save_every=2, repeats=10, batch_size=1)["config"][
            "process"
        ][0]
        assert process["train"]["steps"] == 3000
        assert process["save"]["save_every"] == 600
        assert process["save"]["max_step_saves_to_keep"] == 5

    def test_sdxl_and_flux_select_different_architectures_and_noise_schedules(self):
        sdxl = self.config("sdxl")["config"]["process"][0]
        flux = self.config("flux")["config"]["process"][0]

        assert sdxl["model"] == {
            "name_or_path": "stabilityai/stable-diffusion-xl-base-1.0",
            "arch": "sdxl",
            "is_xl": True,
        }
        assert sdxl["train"]["noise_scheduler"] == "ddpm"
        assert flux["model"]["arch"] == "flux"
        assert flux["model"]["is_flux"] is True
        assert flux["model"]["quantize"] is True
        assert flux["train"]["noise_scheduler"] == "flowmatch"

    def test_krea_trains_on_the_flux_architecture_and_schedule(self):
        krea = self.config("krea")["config"]["process"][0]
        flux = self.config("flux")["config"]["process"][0]

        assert krea["model"] == flux["model"]
        assert krea["train"]["noise_scheduler"] == flux["train"]["noise_scheduler"]

    def test_krea_samples_with_the_flux_sampler(self):
        krea = self.config("krea", sample_prompt="mei_person, portrait")["config"]["process"][0]

        assert krea["sample"]["sampler"] == "flowmatch"
        assert krea["sample"]["guidance_scale"] == 4.0

    def test_sampling_is_off_unless_a_sample_prompt_is_given(self):
        without = self.config()["config"]["process"][0]
        assert "sample" not in without
        assert without["train"]["disable_sampling"] is True

        with_prompt = self.config(sample_prompt="mei_person, portrait")["config"]["process"][0]
        assert with_prompt["sample"]["prompts"] == ["mei_person, portrait"]
        assert with_prompt["sample"]["seed"] == 42
        assert with_prompt["sample"]["sampler"] == "ddpm"
        assert "disable_sampling" not in with_prompt["train"]

    def test_final_samples_render_once_after_the_last_step_each_at_its_own_weight(self):
        final = worker.parse_final_samples({"renders": [
            {"prompt": "mei_person, cafe", "lora_weight": weight, "seed": 7,
             "width": 768, "height": 768}
            for weight in (0.6, 0.8, 1.0)
        ] + [{"prompt": "mei_person, beach", "lora_weight": 1.0}]})
        merged = {**worker.FAMILY_DEFAULTS["sdxl"], "sample_prompt": None}
        config = worker.build_config(
            "sdxl", merged, name="mei_v1", base_model="repo", dataset_dir="/d",
            output_dir="/o", image_count=30, seed=42, final_samples=final,
        )["config"]["process"][0]

        # One ai-toolkit sample item per render: the same seed across the three weights,
        # and the run's seed and resolution where a render names none.
        cafe = {"prompt": "mei_person, cafe", "seed": 7, "width": 768, "height": 768}
        assert config["sample"]["samples"] == [
            {**cafe, "network_multiplier": 0.6},
            {**cafe, "network_multiplier": 0.8},
            {**cafe, "network_multiplier": 1.0},
            {"prompt": "mei_person, beach", "network_multiplier": 1.0, "seed": 42},
        ]
        assert config["sample"]["walk_seed"] is False
        # Never mid-run, never before the first step: only ai-toolkit's closing sample.
        assert config["sample"]["sample_every"] > config["train"]["steps"]
        assert config["train"]["skip_first_sample"] is True
        assert "disable_sampling" not in config["train"]

        # Asked for every checkpoint, it samples at each save as well.
        every = worker.build_config(
            "sdxl", merged, name="mei_v1", base_model="repo", dataset_dir="/d",
            output_dir="/o", image_count=30, seed=42, final_samples=final, every_checkpoint=True,
        )["config"]["process"][0]
        assert every["sample"]["sample_every"] == every["save"]["save_every"]
        assert every["train"]["skip_first_sample"] is True

    def test_the_config_serialises_to_yaml_ai_toolkit_can_read_back(self):
        text = yaml.safe_dump(self.config(), sort_keys=False)
        assert yaml.safe_load(text) == self.config()


class TestFamilies:
    def test_krea_is_accepted_and_resolves_the_flux_defaults(self):
        krea = worker.parse_input(job(family="krea", params={})["input"])
        flux = worker.parse_input(job(family="flux", params={})["input"])

        assert krea["family"] == "krea"
        assert krea["params"] == flux["params"]

    def test_a_krea_job_trains_and_uploads_like_any_other_family(self, dataset_zip):
        result = worker.handler(
            job(family="krea", base_checkpoint={
                "id": "flux-1-krea-dev", "hf_repo": "black-forest-labs/FLUX.1-Krea-dev"
            }),
            trainer=fake_trainer(saves=(6, 12)),
            session=session_with_dataset(dataset_zip),
        )

        assert "error" not in result
        assert result["params"]["family"] == "krea"
        assert [file["final"] for file in result["files"]] == [False, False, True]

    def test_an_unsupported_family_is_refused_naming_the_supported_families(self):
        with pytest.raises(worker.InputError) as refusal:
            worker.parse_input(job(family="h3")["input"])

        message = str(refusal.value)
        assert "family" in message
        for supported in ("sdxl", "flux", "krea"):
            assert supported in message


class TestHappyPath:
    def test_uploads_every_checkpoint_with_its_epoch(self, dataset_zip):
        # 3 images x 2 repeats / batch 1 = 6 steps per epoch; 4 epochs = 24 steps.
        session = session_with_dataset(dataset_zip)

        result = worker.handler(
            job(), trainer=fake_trainer(saves=(6, 12)), session=session
        )

        assert result["files"] == [
            {
                "pathname": "workflows/w1/runs/r1/mei_character_v1_sdxl_000000006.safetensors",
                "epoch": 1,
                "final": False,
            },
            {
                "pathname": "workflows/w1/runs/r1/mei_character_v1_sdxl_000000012.safetensors",
                "epoch": 2,
                "final": False,
            },
            {
                "pathname": "workflows/w1/runs/r1/mei_character_v1_sdxl.safetensors",
                "epoch": 4,
                "final": True,
            },
        ]
        assert result["samples"] == ["workflows/w1/runs/r1/samples/sample_0.jpg"]
        assert result["metrics"]["final_loss"] == pytest.approx(0.024e-01)
        assert result["metrics"]["wall_s"] >= 0
        assert result["params"]["steps"] == 24
        assert isinstance(result["seed"], int)

    def test_returns_the_final_samples_as_test_renders(self, dataset_zip):
        renders = [
            {"prompt": "mei_person, cafe", "lora_weight": 0.6, "seed": 7,
             "width": 768, "height": 768},
            {"prompt": "mei_person, cafe", "lora_weight": 1.0},
        ]
        resolution = worker.FAMILY_DEFAULTS["sdxl"]["resolution"]
        cafe_06 = {"prompt": "mei_person, cafe", "seed": 7, "lora_weight": 0.6,
                   "width": 768, "height": 768}
        cafe_10 = {"prompt": "mei_person, cafe", "seed": 100, "lora_weight": 1.0,
                   "width": resolution, "height": resolution}
        prefix = "workflows/w1/runs/r1/samples"

        result = worker.handler(
            job(final_samples={"renders": renders}, seed=100),
            trainer=fake_trainer(saves=(12,)),
            session=session_with_dataset(dataset_zip),
        )
        # 3 photos x 2 repeats = 6 steps an epoch; 4 epochs end at step 24.
        assert result["test_renders"] == [
            {"pathname": f"{prefix}/1700000000024__000000024_0.jpg", **cafe_06, "epoch": 4},
            {"pathname": f"{prefix}/1700000000024__000000024_1.jpg", **cafe_10, "epoch": 4},
        ]

        # Asked for every checkpoint, the same renders also come from the epoch-2 save.
        result = worker.handler(
            job(final_samples={"renders": renders, "every_checkpoint": True}, seed=100),
            trainer=fake_trainer(saves=(12,)),
            session=session_with_dataset(dataset_zip),
        )
        assert result["test_renders"] == [
            {"pathname": f"{prefix}/1700000000012__000000012_0.jpg", **cafe_06, "epoch": 2},
            {"pathname": f"{prefix}/1700000000012__000000012_1.jpg", **cafe_10, "epoch": 2},
            {"pathname": f"{prefix}/1700000000024__000000024_0.jpg", **cafe_06, "epoch": 4},
            {"pathname": f"{prefix}/1700000000024__000000024_1.jpg", **cafe_10, "epoch": 4},
        ]

    def test_refuses_final_samples_it_cannot_render(self):
        for bad in (
            {"renders": []},
            {"renders": [{"prompt": "x", "lora_weight": 1.0}] * (worker.MAX_FINAL_SAMPLES + 1)},
            {"renders": [{"prompt": "x", "lora_weight": 3.0}]},
            {"renders": [{"prompt": "", "lora_weight": 1.0}]},
            {"prompts": ["mei_person, cafe"], "lora_weight": 0.8},
        ):
            with pytest.raises(worker.InputError):
                worker.parse_final_samples(bad)

    def test_passes_the_seed_to_ai_toolkit_and_echoes_it(self, dataset_zip):
        record = []
        result = worker.handler(
            job(seed=1234),
            trainer=fake_trainer(record=record),
            session=session_with_dataset(dataset_zip),
        )
        assert result["seed"] == 1234
        assert record[0]["env"] == {"SEED": "1234"}

    def test_reports_progress_by_step_with_every_epoch_and_a_time_left(self, dataset_zip):
        session = session_with_dataset(dataset_zip)
        worker.handler(job(), trainer=fake_trainer(), session=session)

        train_posts = [post["body"] for post in session.posts if post["body"]["phase"] == "train"]
        epochs = [body["metrics"]["epoch"] for body in train_posts]
        assert sorted(set(epochs)) == [0, 1, 2, 3, 4]
        assert epochs == sorted(epochs)
        # Steps, not epochs, so the bar moves inside an epoch.
        steps = [body["step"] for body in train_posts]
        assert len(steps) > len(set(epochs))
        assert steps[-1] == train_posts[-1]["total"]
        assert all(body["total"] == train_posts[0]["total"] for body in train_posts)
        assert train_posts[-1]["metrics"]["eta_s"] == 0
        losses = [
            post["body"]["metrics"].get("loss")
            for post in session.posts
            if post["body"]["phase"] == "train"
        ]
        assert losses[-1] is not None

    def test_downloads_a_checkpoint_given_by_url(self, dataset_zip):
        record = []
        worker.handler(
            job(base_checkpoint={"id": "custom", "url": CHECKPOINT_URL}),
            trainer=fake_trainer(record=record),
            session=session_with_dataset(dataset_zip),
        )
        name_or_path = record[0]["config"]["config"]["process"][0]["model"]["name_or_path"]
        # Kept in the model cache under the catalogue id, so the next run on this worker
        # skips the download.
        assert name_or_path.endswith("checkpoints/custom.safetensors")


class TestFailures:
    @pytest.mark.parametrize(
        "overrides, expected",
        [
            ({"family": "sd15"}, "family"),
            ({"output_name": "../escape"}, "output_name"),
            ({"trigger_word": ""}, "trigger_word"),
            ({"dataset_zip_url": "nope"}, "dataset_zip_url"),
            ({"params": {"epochs": 4, "save_every": 5}}, "save_every"),
            ({"params": {"network_dim": 999}}, "network_dim"),
            ({"base_checkpoint": {"id": "x"}}, "base_checkpoint"),
        ],
    )
    def test_invalid_input_is_reported_without_crashing(self, overrides, expected, dataset_zip):
        result = worker.handler(
            job(**overrides), trainer=fake_trainer(), session=session_with_dataset(dataset_zip)
        )
        assert result["error"]["code"] == "invalid_input"
        assert expected in result["error"]["message"]

    def test_a_dataset_missing_captions_is_invalid_input(self, dataset_zip):
        session = FakeSession(
            downloads={DATASET_URL: Path(dataset_zip(omit_captions=True)).read_bytes()}
        )
        result = worker.handler(job(), trainer=fake_trainer(), session=session)
        assert result["error"]["code"] == "invalid_input"
        assert "captions" in result["error"]["message"]

    def test_an_unreachable_dataset_fails_the_job_as_download_failed(self):
        result = worker.handler(job(), trainer=fake_trainer(), session=FakeSession())
        assert result["error"]["code"] == "download_failed"

    def test_a_trainer_crash_is_reported_as_training_failed(self, dataset_zip):
        result = worker.handler(
            job(), trainer=fake_trainer(fail=True), session=session_with_dataset(dataset_zip)
        )
        assert result["error"]["code"] == "training_failed"

    def test_a_run_that_saved_nothing_is_reported_rather_than_returning_no_files(
        self, dataset_zip
    ):
        def silent_trainer(config_path, env):
            yield "starting\n"

        result = worker.handler(
            job(), trainer=silent_trainer, session=session_with_dataset(dataset_zip)
        )
        assert result["error"]["code"] == "training_failed"
        assert "no .safetensors" in result["error"]["message"]

    def test_a_rejected_upload_is_reported_as_upload_failed(self, dataset_zip):
        session = session_with_dataset(dataset_zip)
        session.upload_failure = 403

        result = worker.handler(job(), trainer=fake_trainer(), session=session)
        assert result["error"]["code"] == "upload_failed"
