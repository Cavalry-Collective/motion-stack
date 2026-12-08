"""Best-effort progress reporting back to the LoRA Studio backend.

Training runs for tens of minutes, so the backend wants intermediate state rather than
only the webhook at the end. Reporting must never be able to fail a job that is
otherwise fine: a lost progress POST costs a stale progress bar, a raised exception
would cost the whole GPU run.
"""

from __future__ import annotations

DEFAULT_TIMEOUT = 10


class ProgressReporter:
    def __init__(
        self,
        url: str | None,
        secret: str | None,
        job_id: str | None,
        *,
        session,
        timeout: int = DEFAULT_TIMEOUT,
    ) -> None:
        self._url = url
        self._secret = secret
        self._job_id = job_id
        self._session = session
        self._timeout = timeout

    @classmethod
    def from_input(cls, job_input: dict, job_id: str | None, *, session) -> ProgressReporter:
        return cls(
            job_input.get("progress_url"),
            job_input.get("progress_secret"),
            job_id,
            session=session,
        )

    @property
    def enabled(self) -> bool:
        return bool(self._url)

    def post(
        self,
        phase: str,
        *,
        step: int | None = None,
        total: int | None = None,
        metrics: dict | None = None,
    ) -> bool:
        """Returns whether the update was delivered; callers may ignore it."""
        if not self._url:
            return False
        body = {
            "job_id": self._job_id,
            "phase": phase,
            "step": step,
            "total": total,
            "metrics": metrics or {},
        }
        headers = {"content-type": "application/json"}
        if self._secret:
            headers["X-Job-Secret"] = self._secret
        try:
            response = self._session.post(
                self._url, json=body, headers=headers, timeout=self._timeout
            )
            return response.status_code < 400
        except Exception:  # noqa: BLE001 — progress is never worth failing a job for
            return False

    def post_error(self, message: str) -> bool:
        """Best-effort error report so a job that dies without ever reaching a normal
        `error_response` (e.g. a crash during model load, before anything else runs)
        still leaves a trace. Delegates to `post`, so failures here never raise either."""
        return self.post("error", metrics={"message": message[:2000]})
