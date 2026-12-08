"""Vercel Blob client-upload protocol, implemented for the workers.

Workers hold no Blob account credentials. The backend either mints a client token for
one exact pathname, or exposes its `handleUpload` route so the worker can mint one per
file (`lora-train` does not know its checkpoint filenames until training runs).

The wire protocol is not documented at HTTP level by Vercel, so it was read off the
official SDK (`@vercel/blob@2.6.1`, `dist/chunk-CIIQSN42.js`: `requestApi`,
`createPutMethod`, `createPutHeaders`, `src/multipart/*`) and cross-checked against
https://vercel.com/docs/vercel-blob/client-upload and
https://vercel.com/docs/vercel-blob/using-blob-sdk. In summary:

    PUT  {api}/?pathname=<urlencoded>              body = file bytes
    POST {api}/mpu?pathname=<urlencoded>           x-mpu-action: create|upload|complete

with `authorization: Bearer <client token>`, `x-api-version: 12` and the store id (the
fourth `_`-separated segment of the token) in `x-vercel-blob-store-id`.

`{api}` is Vercel's own endpoint by default, but the job input may point it elsewhere via
`upload.api_url`: a backend running in local-dir storage mode serves this same protocol
itself (`<APP_BASE_URL>/internal/v1/blob`), so nothing in this module has to know which
target it is talking to.
"""

from __future__ import annotations

import json
import mimetypes
import os
import time
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import quote

DEFAULT_API_URL = "https://vercel.com/api/blob"
# Pinned to the version the SDK sends; the API rejects versions it does not know.
BLOB_API_VERSION = "12"
# Same part size the SDK uses, so our parts are sized like the ones Vercel tests with.
PART_SIZE_BYTES = 8 * 1024 * 1024
# Below this a single PUT is simpler and faster; above it (trained .safetensors files
# are 150-300 MB) a dropped connection would restart the whole upload.
MULTIPART_THRESHOLD_BYTES = 100 * 1024 * 1024
MAX_PATHNAME_LENGTH = 950
DEFAULT_TIMEOUT = (10, 300)
DEFAULT_RETRIES = 3


class UploadError(Exception):
    """An output could not be stored in Blob."""


@dataclass(frozen=True)
class UploadTarget:
    """The `upload` object from the job input (see CONTRACTS.md)."""

    prefix: str
    token: str | None
    token_url: str | None
    token_headers: dict
    access: str
    api_url: str | None

    @classmethod
    def from_input(cls, payload: object) -> UploadTarget:
        if not isinstance(payload, dict):
            raise UploadError("upload must be an object")
        kind = payload.get("kind")
        if kind != "vercel-blob-client-token":
            raise UploadError("upload.kind must be 'vercel-blob-client-token'")
        token = payload.get("token")
        token_url = payload.get("token_url")
        if not token and not token_url:
            raise UploadError("upload requires either 'token' or 'token_url'")
        prefix = payload.get("prefix") or ""
        if not isinstance(prefix, str):
            raise UploadError("upload.prefix must be a string")
        headers = payload.get("token_headers") or {}
        if not isinstance(headers, dict):
            raise UploadError("upload.token_headers must be an object")
        access = payload.get("access", "public")
        if access not in ("public", "private"):
            raise UploadError("upload.access must be 'public' or 'private'")
        # Optional: which host speaks the client-upload protocol. Absent means Vercel's
        # own API; a local-dir backend points it at its own /internal/v1/blob mount.
        api_url = payload.get("api_url")
        if api_url is not None and not isinstance(api_url, str):
            raise UploadError("upload.api_url must be a string")
        return cls(
            prefix=prefix.strip("/"),
            token=token,
            token_url=token_url,
            token_headers={str(k): str(v) for k, v in headers.items()},
            access=access,
            api_url=api_url or None,
        )

    def pathname(self, name: str) -> str:
        name = name.lstrip("/")
        pathname = f"{self.prefix}/{name}" if self.prefix else name
        if "//" in pathname:
            raise UploadError(f"pathname cannot contain '//': {pathname}")
        if len(pathname) > MAX_PATHNAME_LENGTH:
            raise UploadError(f"pathname is longer than {MAX_PATHNAME_LENGTH} characters")
        return pathname


class BlobUploader:
    """Uploads worker outputs and returns their pathnames.

    Job outputs carry pathnames only — bytes never travel through the RunPod response,
    which has a 10-20 MB payload limit and would break webhook delivery.
    """

    def __init__(
        self,
        target: UploadTarget,
        *,
        session,
        api_url: str | None = None,
        part_size: int = PART_SIZE_BYTES,
        multipart_threshold: int = MULTIPART_THRESHOLD_BYTES,
        retries: int = DEFAULT_RETRIES,
        timeout: tuple[int, int] = DEFAULT_TIMEOUT,
        sleep=time.sleep,
    ) -> None:
        self._target = target
        self._session = session
        # Explicit argument wins, then whatever the job input asked for, then Vercel.
        self._api_url = (api_url or target.api_url or DEFAULT_API_URL).rstrip("/")
        self._part_size = part_size
        self._multipart_threshold = multipart_threshold
        self._retries = retries
        self._timeout = timeout
        self._sleep = sleep

    def upload_file(self, local_path: str | os.PathLike[str], name: str) -> str:
        """Upload one file under the target prefix; returns its blob pathname."""
        path = Path(local_path)
        if not path.is_file():
            raise UploadError(f"nothing to upload at {path}")
        pathname = self._target.pathname(name)
        size = path.stat().st_size
        content_type = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        token = self._token_for(pathname, multipart=size > self._multipart_threshold)

        if size > self._multipart_threshold:
            self._multipart_upload(path, pathname, token, content_type)
        else:
            with open(path, "rb") as body:
                self._request(
                    "PUT",
                    f"/?pathname={quote(pathname, safe='')}",
                    token=token,
                    headers=self._put_headers(content_type),
                    data=body,
                )
        return pathname

    def _multipart_upload(self, path: Path, pathname: str, token: str, content_type: str) -> None:
        query = f"/mpu?pathname={quote(pathname, safe='')}"
        created = self._request(
            "POST",
            query,
            token=token,
            headers={**self._put_headers(content_type), "x-mpu-action": "create"},
        )
        key, upload_id = created["key"], created["uploadId"]
        mpu_headers = {
            **self._put_headers(content_type),
            "x-mpu-key": quote(key, safe=""),
            "x-mpu-upload-id": upload_id,
        }

        parts = []
        with open(path, "rb") as handle:
            for part_number in range(1, 10_001):
                chunk = handle.read(self._part_size)
                if not chunk:
                    break
                # Parts are uploaded serially: a worker is already the only thing on the
                # GPU box, and serial upload keeps failure handling to one retry loop.
                uploaded = self._request(
                    "POST",
                    query,
                    token=token,
                    headers={
                        **mpu_headers,
                        "x-mpu-action": "upload",
                        "x-mpu-part-number": str(part_number),
                    },
                    data=chunk,
                )
                parts.append({"partNumber": part_number, "etag": uploaded["etag"]})

        self._request(
            "POST",
            query,
            token=token,
            headers={
                **mpu_headers,
                "x-mpu-action": "complete",
                "content-type": "application/json",
            },
            data=json.dumps(parts),
        )

    def _put_headers(self, content_type: str) -> dict:
        return {
            "x-content-type": content_type,
            "x-vercel-blob-access": self._target.access,
        }

    def _token_for(self, pathname: str, *, multipart: bool) -> str:
        """A client token authorises exactly one pathname, so multi-file jobs mint one
        token per file through the backend's `handleUpload` route (the same request the
        browser SDK makes: `retrieveClientToken` in @vercel/blob/client)."""
        if self._target.token:
            return self._target.token
        body = {
            "type": "blob.generate-client-token",
            "payload": {"pathname": pathname, "clientPayload": None, "multipart": multipart},
        }
        response = self._session.post(
            self._target.token_url,
            json=body,
            headers={"content-type": "application/json", **self._target.token_headers},
            timeout=self._timeout,
        )
        if response.status_code >= 400:
            raise UploadError(
                f"token_url returned {response.status_code} for {pathname}"
            )
        token = (response.json() or {}).get("clientToken")
        if not token:
            raise UploadError(f"token_url returned no clientToken for {pathname}")
        return token

    def _request(self, method: str, path: str, *, token: str, headers: dict, data=None) -> dict:
        url = f"{self._api_url}{path}"
        request_headers = {
            "authorization": f"Bearer {token}",
            "x-api-version": BLOB_API_VERSION,
            "x-vercel-blob-store-id": _store_id(token),
            **headers,
        }
        last_error: Exception | None = None
        for attempt in range(self._retries):
            if attempt:
                self._sleep(2.0 * attempt)
                if hasattr(data, "seek"):
                    data.seek(0)
            try:
                response = self._session.request(
                    method, url, headers=request_headers, data=data, timeout=self._timeout
                )
                if response.status_code >= 500 or response.status_code == 429:
                    raise UploadError(f"{method} {path} returned {response.status_code}")
                if response.status_code >= 400:
                    raise _PermanentUploadError(
                        f"{method} {path} returned {response.status_code}: {_body(response)}"
                    )
                return response.json() or {}
            except _PermanentUploadError as exc:
                raise UploadError(str(exc)) from exc
            except Exception as exc:  # noqa: BLE001 — retry any transport failure
                last_error = exc
        raise UploadError(f"{method} {path} failed after {self._retries} attempts: {last_error}")


class _PermanentUploadError(Exception):
    """Internal marker: a 4xx will not get better by retrying."""


def _store_id(token: str) -> str:
    """`vercel_blob_client_<storeId>_<payload>` — the SDK parses the store id the same
    way (`parseStoreIdFromReadWriteToken`) because it is not encoded in the token body."""
    parts = token.split("_")
    if len(parts) < 4 or not parts[3]:
        raise UploadError("upload token is not a Vercel Blob token")
    return parts[3]


def _body(response) -> str:
    try:
        return json.dumps(response.json())[:500]
    except Exception:  # noqa: BLE001 — error bodies are best-effort context only
        return ""
