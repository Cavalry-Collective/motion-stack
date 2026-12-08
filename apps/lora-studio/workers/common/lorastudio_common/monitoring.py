"""Error monitoring through Sentry, off unless the worker's template sets SENTRY_DSN.

Only unexpected failures are reported (see `run_guarded`): an `invalid_input` or a dead
download is the caller's problem, not an incident in the worker.
"""

from __future__ import annotations

import os
import re

_enabled = False

# A download error can quote a Civitai `?token=` URL or a signed Blob URL.
_CREDENTIAL_IN_TEXT = re.compile(r"\b(token|key|secret|password|sig|signature)=[^&\s\"']+", re.I)


def scrub_event(event: dict, _hint: dict | None = None) -> dict:
    """Redact credentials an exception message quotes before the event leaves."""
    for exception in (event.get("exception") or {}).get("values") or []:
        if exception.get("value"):
            exception["value"] = _CREDENTIAL_IN_TEXT.sub(r"\1=[redacted]", exception["value"])
    return event


def init_sentry() -> bool:
    """Start the Sentry client if SENTRY_DSN is set. Returns whether monitoring is on.

    sentry_sdk is imported here, not at module level, so the shared package still
    imports on a laptop or in CI where only requirements-dev.txt is installed.
    """
    global _enabled
    dsn = os.environ.get("SENTRY_DSN")
    if not dsn:
        return False
    import sentry_sdk

    sentry_sdk.init(
        dsn=dsn,
        # The image revision CI built (each Dockerfile's GIT_SHA build arg).
        release=os.environ.get("GIT_SHA"),
        data_collection={
            # A job input carries the Blob upload token and signed source URLs, and
            # every frame of the handler holds it. Local variables must never leave.
            "stack_frame_variables": False,
            "user_info": False,
        },
        max_breadcrumbs=0,
        traces_sample_rate=0,
        before_send=scrub_event,
    )
    _enabled = True
    return True


def report_failure(error: BaseException) -> None:
    """Send one unexpected handler failure and wait briefly for delivery.

    RunPod may stop an idle worker soon after the job returns, so the event is flushed
    before the handler answers rather than left to the background transport.
    """
    if not _enabled:
        return
    import sentry_sdk

    sentry_sdk.capture_exception(error)
    sentry_sdk.flush(timeout=2)
