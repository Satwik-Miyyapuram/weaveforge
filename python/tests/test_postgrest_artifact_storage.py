"""Path validation for PostgrestArtifactStorage.upload."""

from __future__ import annotations

import pytest

from weaveforge.features.experiments.infrastructure.postgrest_artifact_storage import (
    PostgrestArtifactStorage,
)


class _StubBucket:
    def __init__(self) -> None:
        self.uploads: list[str] = []

    def upload(self, path: str, data: bytes, opts: dict) -> None:
        self.uploads.append(path)

    def create_signed_url(self, path: str, expires: int) -> dict[str, str]:
        return {"signedURL": f"https://example.test/{path}"}


class _StubStorage:
    def __init__(self, bucket: _StubBucket) -> None:
        self._bucket = bucket

    def from_(self, _name: str) -> _StubBucket:
        return self._bucket


class _StubClient:
    def __init__(self, bucket: _StubBucket) -> None:
        self.storage = _StubStorage(bucket)


def test_upload_accepts_safe_paths() -> None:
    bucket = _StubBucket()
    store = PostgrestArtifactStorage(_StubClient(bucket), "user-1")
    url = store.upload("exp-1", "plots/loss.png", b"png")
    assert bucket.uploads == ["user-1/exp-1/plots/loss.png"]
    assert url == "https://example.test/user-1/exp-1/plots/loss.png"


@pytest.mark.parametrize(
    ("exp_id", "name"),
    [
        ("", "a.png"),
        ("  ", "a.png"),
        ("../other", "a.png"),
        ("exp/sub", "a.png"),
        ("exp\\sub", "a.png"),
        ("exp%2fsub", "a.png"),
        ("exp?x=1", "a.png"),
        ("exp#frag", "a.png"),
        ("exp\r\n", "a.png"),
        ("exp-1", ""),
        ("exp-1", "/leading.png"),
        ("exp-1", "../escape.png"),
        ("exp-1", "sub/../escape.png"),
        ("exp-1", "sub\\escape.png"),
        ("exp-1", "a..b.png"),
        ("exp-1", "%2e%2e/escape.png"),
        ("exp-1", "sub/%2f/a.png"),
        ("exp-1", "a.png?upsert=false"),
        ("exp-1", "a.png#frag"),
        ("exp-1", "sub/   /a.png"),
        ("exp-1", "sub/ . /a.png"),
        ("exp-1", "a\r\nb.png"),
        ("exp-1", "a\x7fb.png"),
    ],
)
def test_upload_rejects_path_traversal_and_empty_segments(exp_id: str, name: str) -> None:
    bucket = _StubBucket()
    store = PostgrestArtifactStorage(_StubClient(bucket), "user-1")
    with pytest.raises(ValueError):
        store.upload(exp_id, name, b"data")
    assert bucket.uploads == []


@pytest.mark.parametrize(
    "bad_user_id",
    [
        "",
        "   ",
        "../other",
        "user/sub",
        "user\\sub",
        "%2e%2e",
        "%2f",
        "user?upsert=false",
        "user#frag",
        "user\r\n",
        "user\x7f",
    ],
)
def test_init_rejects_invalid_user_id(bad_user_id: str) -> None:
    bucket = _StubBucket()
    with pytest.raises(ValueError):
        PostgrestArtifactStorage(_StubClient(bucket), bad_user_id)
