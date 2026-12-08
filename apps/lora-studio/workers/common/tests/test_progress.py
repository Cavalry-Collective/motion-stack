from __future__ import annotations

from lorastudio_common import ProgressReporter

from conftest import FakeResponse, FakeSession

JOB_INPUT = {
    "progress_url": "https://studio.example/api/jobs/progress",
    "progress_secret": "s3cret",
}


def test_posts_the_documented_body_and_auth_header():
    session = FakeSession()
    reporter = ProgressReporter.from_input(JOB_INPUT, "job-1", session=session)

    assert reporter.post("train", step=3, total=10, metrics={"loss": 0.12}) is True

    post = session.posts[0]
    assert post["url"] == JOB_INPUT["progress_url"]
    assert post["body"] == {
        "job_id": "job-1",
        "phase": "train",
        "step": 3,
        "total": 10,
        "metrics": {"loss": 0.12},
    }
    assert post["headers"]["X-Job-Secret"] == "s3cret"


def test_is_a_no_op_when_the_backend_asked_for_no_progress():
    session = FakeSession()
    reporter = ProgressReporter.from_input({}, "job-1", session=session)

    assert reporter.enabled is False
    assert reporter.post("train") is False
    assert session.posts == []


def test_a_failed_post_never_raises():
    class BrokenSession(FakeSession):
        def post(self, url, json=None, headers=None, timeout=None):
            raise ConnectionError("backend is down")

    reporter = ProgressReporter.from_input(JOB_INPUT, "job-1", session=BrokenSession())
    assert reporter.post("train") is False


def test_an_error_status_is_reported_but_not_raised():
    class RejectingSession(FakeSession):
        def post(self, url, json=None, headers=None, timeout=None):
            return FakeResponse(status_code=401)

    reporter = ProgressReporter.from_input(JOB_INPUT, "job-1", session=RejectingSession())
    assert reporter.post("train") is False


def test_post_error_posts_the_error_phase_with_a_truncated_message():
    session = FakeSession()
    reporter = ProgressReporter.from_input(JOB_INPUT, "job-1", session=session)

    assert reporter.post_error("x" * 2500) is True

    post = session.posts[0]
    assert post["body"]["phase"] == "error"
    assert post["body"]["job_id"] == "job-1"
    assert post["body"]["metrics"] == {"message": "x" * 2000}


def test_post_error_never_raises():
    class BrokenSession(FakeSession):
        def post(self, url, json=None, headers=None, timeout=None):
            raise ConnectionError("backend is down")

    reporter = ProgressReporter.from_input(JOB_INPUT, "job-1", session=BrokenSession())
    assert reporter.post_error("boom") is False
