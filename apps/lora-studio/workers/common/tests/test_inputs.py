from __future__ import annotations

import json
import zipfile

import pytest
from lorastudio_common import inputs

from conftest import FakeResponse, FakeSession


class TestValidation:
    def test_require_str_rejects_blank(self):
        with pytest.raises(inputs.InputError):
            inputs.require_str({"instruction": "   "}, "instruction")

    def test_require_url_rejects_non_http_scheme(self):
        with pytest.raises(inputs.InputError):
            inputs.require_url({"url": "file:///etc/passwd"}, "url")

    def test_require_int_rejects_booleans(self):
        with pytest.raises(inputs.InputError):
            inputs.require_int({"steps": True}, "steps", minimum=1, maximum=10)

    def test_require_int_applies_default_and_range(self):
        assert inputs.require_int({}, "steps", minimum=1, maximum=50, default=28) == 28
        with pytest.raises(inputs.InputError):
            inputs.require_int({"steps": 99}, "steps", minimum=1, maximum=50)

    def test_require_choice_reports_the_allowed_values(self):
        with pytest.raises(inputs.InputError, match="sdxl, flux"):
            inputs.require_choice({"family": "sd15"}, "family", ("sdxl", "flux"))

    def test_seed_is_optional_but_must_be_an_integer(self):
        assert inputs.require_seed({}) is None
        assert inputs.require_seed({"seed": 7}) == 7
        with pytest.raises(inputs.InputError):
            inputs.require_seed({"seed": "7"})


class TestDownload:
    def test_writes_the_body_to_disk(self, tmp_path):
        session = FakeSession(downloads={"https://blob/x.png": b"pixels"})
        path = inputs.download_to_path(
            "https://blob/x.png", tmp_path / "x.png", session=session, sleep=lambda _: None
        )
        assert path.read_bytes() == b"pixels"

    def test_retries_transient_failures_then_succeeds(self, tmp_path):
        class FlakySession(FakeSession):
            calls = 0

            def get(self, url, stream=False, timeout=None):
                FlakySession.calls += 1
                if FlakySession.calls == 1:
                    return FakeResponse(status_code=503)
                return FakeResponse(content=b"ok")

        path = inputs.download_to_path(
            "https://blob/x", tmp_path / "x", session=FlakySession(), sleep=lambda _: None
        )
        assert path.read_bytes() == b"ok"
        assert FlakySession.calls == 2

    def test_gives_up_after_the_retry_budget(self, tmp_path):
        class DeadSession(FakeSession):
            def get(self, url, stream=False, timeout=None):
                return FakeResponse(status_code=500)

        with pytest.raises(inputs.DownloadError):
            inputs.download_to_path(
                "https://blob/x", tmp_path / "x", session=DeadSession(),
                retries=2, sleep=lambda _: None,
            )

    def test_does_not_retry_a_client_error(self, tmp_path):
        session = FakeSession()
        with pytest.raises(inputs.DownloadError, match="404"):
            inputs.download_to_path(
                "https://blob/missing", tmp_path / "x", session=session, sleep=lambda _: None
            )
        assert len(session.requests) == 1

    def test_download_errors_redact_signed_url_credentials(self, tmp_path):
        url = "https://user:password@blob.example/missing?token=secret#fragment"
        with pytest.raises(inputs.DownloadError) as caught:
            inputs.download_to_path(
                url, tmp_path / "x", session=FakeSession(), sleep=lambda _: None
            )

        message = str(caught.value)
        assert "https://blob.example/missing" in message
        assert "password" not in message
        assert "secret" not in message
        assert "fragment" not in message

    def test_transport_errors_that_quote_the_path_lose_its_query(self, tmp_path):
        class QuotingSession:
            def get(self, url, **_):
                raise OSError(
                    "Max retries exceeded with url: /missing?token=secret (Caused by refused)"
                )

        with pytest.raises(inputs.DownloadError) as caught:
            inputs.download_to_path(
                "https://blob.example/missing?token=secret",
                tmp_path / "x",
                session=QuotingSession(),
                sleep=lambda _: None,
            )
        assert "secret" not in str(caught.value)

    def test_refuses_a_declared_size_over_the_cap(self, tmp_path):
        session = FakeSession(downloads={"https://blob/big": b"0123456789"})
        with pytest.raises(inputs.DownloadError, match="cap"):
            inputs.download_to_path(
                "https://blob/big", tmp_path / "big", session=session, max_bytes=5,
                sleep=lambda _: None,
            )

    def test_stops_a_body_that_grows_past_the_cap(self, tmp_path):
        class UndeclaredSession(FakeSession):
            def get(self, url, stream=False, timeout=None):
                return FakeResponse(content=b"0123456789")

        with pytest.raises(inputs.DownloadError, match="cap"):
            inputs.download_to_path(
                "https://blob/big", tmp_path / "big", session=UndeclaredSession(),
                max_bytes=5, sleep=lambda _: None,
            )


class TestDatasetZip:
    def test_reads_the_manifest_and_images(self, tmp_path, dataset_zip):
        dataset = inputs.extract_dataset_zip(dataset_zip(count=4), tmp_path / "out")
        assert dataset.image_count == 4
        assert dataset.trigger_word == "mei_person"
        assert dataset.resolution == 1024
        assert (dataset.images_dir / "000.png").is_file()

    def test_rejects_images_without_captions(self, tmp_path, dataset_zip):
        with pytest.raises(inputs.InputError, match="captions"):
            inputs.extract_dataset_zip(dataset_zip(omit_captions=True), tmp_path / "out")

    def test_rejects_a_manifest_count_that_disagrees_with_the_zip(self, tmp_path):
        path = tmp_path / "bad.zip"
        with zipfile.ZipFile(path, "w") as archive:
            archive.writestr("manifest.json", json.dumps({"trigger_word": "t", "count": 9}))
            archive.writestr("images/000.png", b"x")
            archive.writestr("images/000.txt", "t")
        with pytest.raises(inputs.InputError, match="declares 9"):
            inputs.extract_dataset_zip(path, tmp_path / "out")

    def test_rejects_path_traversal(self, tmp_path):
        path = tmp_path / "evil.zip"
        with zipfile.ZipFile(path, "w") as archive:
            archive.writestr("../escape.txt", "pwned")
        with pytest.raises(inputs.InputError, match="unsafe path"):
            inputs.extract_dataset_zip(path, tmp_path / "out")

    def test_rejects_a_zip_that_unpacks_past_the_size_cap(self, tmp_path, monkeypatch):
        monkeypatch.setattr(inputs, "MAX_DATASET_UNZIPPED_BYTES", 1000)
        path = tmp_path / "bomb.zip"
        with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("images/000.png", b"0" * 5000)
        with pytest.raises(inputs.InputError, match="unpacks to"):
            inputs.extract_dataset_zip(path, tmp_path / "out")
        assert not (tmp_path / "out" / "images" / "000.png").exists()

    def test_rejects_a_file_that_is_not_a_zip(self, tmp_path):
        path = tmp_path / "not.zip"
        path.write_bytes(b"definitely not a zip")
        with pytest.raises(inputs.InputError, match="readable zip"):
            inputs.extract_dataset_zip(path, tmp_path / "out")


def _cache(url, key, session):
    from lorastudio_common.model_cache import cached_download

    return cached_download(
        url, key, kind="checkpoints", keep=2, session=session, max_bytes=1024
    )


class TestModelCache:
    """Downloads that a warm worker keeps between jobs (lorastudio_common.model_cache)."""

    def test_a_second_request_for_the_same_key_reuses_the_file(self):
        from conftest import FakeSession

        url = "https://civitai.example/ckpt"
        session = FakeSession(downloads={url: b"weights"})
        first = _cache(url, "example-real", session)
        second = _cache(url, "example-real", session)
        assert first == second and first.read_bytes() == b"weights"
        assert [call for call in session.requests if call[0] == "GET"] == [("GET", url)]

    def test_keeps_only_the_most_recent_files_of_a_kind(self):
        from conftest import FakeSession

        urls = {f"https://civitai.example/{name}": name.encode() for name in ("a", "b", "c")}
        session = FakeSession(downloads=urls)
        paths = [_cache(url, url[-1], session) for url in urls]
        assert [path.exists() for path in paths] == [False, True, True]

    def test_a_signed_url_keys_on_its_address_without_the_query(self):
        from lorastudio_common.model_cache import url_key

        signed = "https://blob.example/lora.safetensors"
        assert url_key(f"{signed}?sig=1") == url_key(f"{signed}?sig=2")
        assert url_key("https://blob.example/a.safetensors") != url_key(signed)

    def test_the_cache_stays_on_the_container_disk_unless_a_folder_is_named(self, monkeypatch):
        from lorastudio_common import model_cache

        monkeypatch.delenv("MODEL_CACHE_DIR")
        assert model_cache.cache_root() == model_cache.CONTAINER_CACHE
        monkeypatch.setenv("MODEL_CACHE_DIR", "/mnt/elsewhere")
        assert str(model_cache.cache_root()) == "/mnt/elsewhere"
