from __future__ import annotations

import random

import lorastudio_common as common


def test_known_failures_map_to_their_contract_codes():
    cases = {
        common.InputError("bad width"): "invalid_input",
        common.DownloadError("gone"): "download_failed",
        common.UploadError("nope"): "upload_failed",
    }
    for error, code in cases.items():
        def raise_it(error=error):
            raise error

        assert common.run_guarded(raise_it, fallback_code="inference_failed") == {
            "error": {"code": code, "message": str(error)}
        }


def test_an_unexpected_failure_uses_the_callers_fallback_code():
    def out_of_memory():
        raise RuntimeError("CUDA out of memory")

    result = common.run_guarded(out_of_memory, fallback_code="inference_failed")
    assert result["error"]["code"] == "inference_failed"
    assert "CUDA out of memory" in result["error"]["message"]


def test_a_successful_body_is_returned_untouched():
    assert common.run_guarded(lambda: {"pathname": "a/b.png"}, fallback_code="x") == {
        "pathname": "a/b.png"
    }


def test_a_given_seed_wins_and_a_missing_one_is_drawn():
    assert common.draw_seed(42) == 42
    drawn = common.draw_seed(None, random.Random(1))
    assert 0 <= drawn <= common.MAX_SEED


class _RecordingReporter:
    def __init__(self):
        self.messages = []

    def post_error(self, message):
        self.messages.append(message)
        return True


def test_an_exception_is_reported_to_the_reporter_before_the_error_response_returns():
    reporter = _RecordingReporter()

    def blow_up():
        raise RuntimeError("CUDA out of memory")

    result = common.run_guarded(blow_up, fallback_code="inference_failed", reporter=reporter)

    assert result["error"]["code"] == "inference_failed"
    assert len(reporter.messages) == 1
    assert reporter.messages[0].startswith("RuntimeError: CUDA out of memory\n")


def test_a_known_input_error_is_also_reported_to_the_reporter():
    reporter = _RecordingReporter()

    def bad_input():
        raise common.InputError("bad width")

    result = common.run_guarded(bad_input, fallback_code="inference_failed", reporter=reporter)

    assert result == {"error": {"code": "invalid_input", "message": "bad width"}}
    assert len(reporter.messages) == 1
    assert reporter.messages[0].startswith("InputError: bad width\n")


def test_no_reporter_means_no_reporting_and_no_crash():
    result = common.run_guarded(
        lambda: (_ for _ in ()).throw(RuntimeError("boom")), fallback_code="x"
    )
    assert result["error"]["code"] == "x"


def test_a_successful_run_never_touches_the_reporter():
    reporter = _RecordingReporter()
    result = common.run_guarded(
        lambda: {"ok": True}, fallback_code="x", reporter=reporter
    )
    assert result == {"ok": True}
    assert reporter.messages == []


def test_error_monitoring_stays_off_without_a_dsn(monkeypatch):
    monkeypatch.delenv("SENTRY_DSN", raising=False)
    assert common.init_sentry() is False


def test_an_error_report_redacts_credentials_quoted_in_the_message():
    from lorastudio_common.monitoring import scrub_event

    event = {"exception": {"values": [{"value": "GET https://civitai.com/d?token=abc&type=Model"}]}}
    assert scrub_event(event)["exception"]["values"][0]["value"] == (
        "GET https://civitai.com/d?token=[redacted]&type=Model"
    )
