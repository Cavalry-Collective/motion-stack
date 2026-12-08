from __future__ import annotations

import json

import pytest
from lorastudio_common import blob

from conftest import FakeSession

TOKEN = "vercel_blob_client_st0re_payload"
TARGET = {"kind": "vercel-blob-client-token", "token": TOKEN, "prefix": "workflows/w1/items"}
# What a backend in local-dir storage mode puts on `upload.api_url`: it serves the same
# client-upload protocol itself, so the worker only changes where it points.
LOCAL_API = "https://tunnel.example/internal/v1/blob"


def uploader(session, target=TARGET, **kwargs):
    parsed = blob.UploadTarget.from_input(target)
    return blob.BlobUploader(
        parsed, session=session, api_url=parsed.api_url, sleep=lambda _: None, **kwargs
    )


class TestUploadTarget:
    def test_rejects_an_unknown_kind(self):
        with pytest.raises(blob.UploadError, match="upload.kind"):
            blob.UploadTarget.from_input({"kind": "s3", "token": TOKEN})

    def test_requires_a_token_or_a_token_url(self):
        with pytest.raises(blob.UploadError, match="token"):
            blob.UploadTarget.from_input({"kind": "vercel-blob-client-token", "prefix": "a"})

    def test_joins_the_prefix_and_name(self):
        target = blob.UploadTarget.from_input(TARGET)
        assert target.pathname("00.png") == "workflows/w1/items/00.png"

    def test_rejects_an_over_long_pathname(self):
        target = blob.UploadTarget.from_input(TARGET)
        with pytest.raises(blob.UploadError, match="longer than"):
            target.pathname("x" * 1000)

    def test_defaults_the_api_url_to_vercels(self):
        assert blob.UploadTarget.from_input(TARGET).api_url is None

    def test_reads_an_api_url_override(self):
        target = blob.UploadTarget.from_input({**TARGET, "api_url": LOCAL_API})
        assert target.api_url == LOCAL_API

    def test_rejects_a_non_string_api_url(self):
        with pytest.raises(blob.UploadError, match="upload.api_url"):
            blob.UploadTarget.from_input({**TARGET, "api_url": 7})


class TestSingleUpload:
    def test_puts_the_file_with_the_documented_headers(self, tmp_path):
        source = tmp_path / "render.png"
        source.write_bytes(b"pixels")
        session = FakeSession()

        pathname = uploader(session).upload_file(source, "render.png")

        assert pathname == "workflows/w1/items/render.png"
        request = session.uploads[0]
        assert request["method"] == "PUT"
        assert request["url"] == (
            "https://vercel.com/api/blob/?pathname=workflows%2Fw1%2Fitems%2Frender.png"
        )
        assert request["headers"]["authorization"] == f"Bearer {TOKEN}"
        assert request["headers"]["x-api-version"] == "12"
        assert request["headers"]["x-vercel-blob-store-id"] == "st0re"
        assert request["headers"]["x-content-type"] == "image/png"
        assert request["headers"]["x-vercel-blob-access"] == "public"
        assert request["body"] == b"pixels"

    def test_puts_through_the_api_url_from_the_job_input(self, tmp_path):
        source = tmp_path / "render.png"
        source.write_bytes(b"pixels")
        session = FakeSession()

        uploader(session, target={**TARGET, "api_url": f"{LOCAL_API}/"}).upload_file(
            source, "render.png"
        )

        assert session.uploads[0]["url"] == (
            f"{LOCAL_API}/?pathname=workflows%2Fw1%2Fitems%2Frender.png"
        ), "a trailing slash on api_url must not double up"

    def test_reports_a_rejected_upload(self, tmp_path):
        source = tmp_path / "render.png"
        source.write_bytes(b"pixels")
        session = FakeSession()
        session.upload_failure = 403

        with pytest.raises(blob.UploadError, match="403"):
            uploader(session).upload_file(source, "render.png")
        assert len(session.uploads) == 1, "a 4xx must not be retried"

    def test_retries_a_server_error(self, tmp_path):
        source = tmp_path / "render.png"
        source.write_bytes(b"pixels")

        class FlakySession(FakeSession):
            attempts = 0

            def request(self, method, url, headers=None, data=None, timeout=None):
                FlakySession.attempts += 1
                if FlakySession.attempts == 1:
                    self.upload_failure = 500
                else:
                    self.upload_failure = None
                return super().request(method, url, headers=headers, data=data, timeout=timeout)

        session = FlakySession()
        uploader(session).upload_file(source, "render.png")
        assert FlakySession.attempts == 2
        assert session.uploads[-1]["body"] == b"pixels", "the body is rewound before the retry"

    def test_refuses_to_upload_a_missing_file(self, tmp_path):
        with pytest.raises(blob.UploadError, match="nothing to upload"):
            uploader(FakeSession()).upload_file(tmp_path / "gone.png", "gone.png")


class TestMultipartUpload:
    def test_splits_large_files_into_parts_and_completes(self, tmp_path):
        source = tmp_path / "lora.safetensors"
        source.write_bytes(b"x" * 25)
        session = FakeSession()

        pathname = uploader(session, part_size=10, multipart_threshold=20).upload_file(
            source, "lora.safetensors"
        )

        assert pathname == "workflows/w1/items/lora.safetensors"
        actions = [r["headers"].get("x-mpu-action") for r in session.uploads]
        assert actions == ["create", "upload", "upload", "upload", "complete"]
        parts = [r for r in session.uploads if r["headers"].get("x-mpu-action") == "upload"]
        assert [p["headers"]["x-mpu-part-number"] for p in parts] == ["1", "2", "3"]
        assert [len(p["body"]) for p in parts] == [10, 10, 5]
        assert parts[0]["headers"]["x-mpu-upload-id"] == "upload-1"
        assert parts[0]["headers"]["x-mpu-key"] == "blob-key"

        complete = session.uploads[-1]
        assert json.loads(complete["body"]) == [
            {"partNumber": 1, "etag": "etag-1"},
            {"partNumber": 2, "etag": "etag-2"},
            {"partNumber": 3, "etag": "etag-3"},
        ]

    def test_runs_every_multipart_call_against_the_api_url_from_the_job_input(self, tmp_path):
        source = tmp_path / "lora.safetensors"
        source.write_bytes(b"x" * 25)
        session = FakeSession()

        uploader(
            session, target={**TARGET, "api_url": LOCAL_API}, part_size=10, multipart_threshold=20
        ).upload_file(source, "lora.safetensors")

        expected = f"{LOCAL_API}/mpu?pathname=workflows%2Fw1%2Fitems%2Flora.safetensors"
        assert [r["url"] for r in session.uploads] == [expected] * 5

    def test_small_files_stay_on_the_single_put_path(self, tmp_path):
        source = tmp_path / "small.png"
        source.write_bytes(b"x" * 5)
        session = FakeSession()

        uploader(session, part_size=10, multipart_threshold=20).upload_file(source, "small.png")

        assert [r["method"] for r in session.uploads] == ["PUT"]


class TestTokenMinting:
    def test_asks_the_backend_for_a_token_per_pathname(self, tmp_path):
        source = tmp_path / "render.png"
        source.write_bytes(b"pixels")
        session = FakeSession(token="vercel_blob_client_st0re_minted")
        target = blob.UploadTarget.from_input(
            {
                "kind": "vercel-blob-client-token",
                "token_url": "https://studio.example/api/blob/upload",
                "token_headers": {"x-worker-secret": "s3cret"},
                "prefix": "workflows/w1/runs",
            }
        )

        blob.BlobUploader(target, session=session, sleep=lambda _: None).upload_file(
            source, "lora.safetensors"
        )

        minted = session.posts[0]
        assert minted["url"] == "https://studio.example/api/blob/upload"
        assert minted["body"] == {
            "type": "blob.generate-client-token",
            "payload": {
                "pathname": "workflows/w1/runs/lora.safetensors",
                "clientPayload": None,
                "multipart": False,
            },
        }
        assert minted["headers"]["x-worker-secret"] == "s3cret"
        assert session.uploads[0]["headers"]["authorization"] == (
            "Bearer vercel_blob_client_st0re_minted"
        )

    def test_fails_clearly_when_the_backend_returns_no_token(self, tmp_path):
        source = tmp_path / "render.png"
        source.write_bytes(b"pixels")
        target = blob.UploadTarget.from_input(
            {
                "kind": "vercel-blob-client-token",
                "token_url": "https://studio.example/api/blob/upload",
                "prefix": "p",
            }
        )
        with pytest.raises(blob.UploadError, match="no clientToken"):
            blob.BlobUploader(target, session=FakeSession(), sleep=lambda _: None).upload_file(
                source, "render.png"
            )
