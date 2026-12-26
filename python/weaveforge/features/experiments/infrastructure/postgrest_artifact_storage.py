"""Uploads experiment artifacts (matplotlib figures, plots, small checkpoints)
to the private ``experiment-artifacts`` bucket (migration 0017) and returns a
link to store in ``experiments.artifacts``.

Files live at ``<user_id>/<experiment_id>/<name>`` so the per-user storage
policies scope them to the caller (mirrors the web app's paper-images store).
"""

from __future__ import annotations

from typing import Any

_BUCKET = "experiment-artifacts"
#: The bucket is private; we hand back a signed URL. Long-lived because a thesis
#: artifact link is meant to keep working. ~10 years in seconds.
_DEFAULT_EXPIRES = 10 * 365 * 24 * 3600


def _validate_path_segment(value: str, label: str, *, allow_slash: bool) -> str:
    if not isinstance(value, str) or not value or not value.strip():
        raise ValueError(f"{label} must be a non-empty string")
    if value.startswith("/") or any(ch in value for ch in ("\\", "%", "?", "#")):
        raise ValueError(f"Invalid {label}: {value!r}")
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in value):
        raise ValueError(f"Invalid {label}: {value!r}")
    if not allow_slash and "/" in value:
        raise ValueError(f"Invalid {label}: {value!r}")
    segments = value.split("/")
    if any(seg.strip() in ("", ".", "..") or ".." in seg for seg in segments):
        raise ValueError(f"Invalid {label}: {value!r}")
    return value


class PostgrestArtifactStorage:
    def __init__(self, client: Any, user_id: str, expires_in: int = _DEFAULT_EXPIRES) -> None:
        self._db = client
        self._user_id = _validate_path_segment(user_id, "user_id", allow_slash=False)
        self._expires_in = expires_in

    def upload(
        self,
        experiment_id: str,
        name: str,
        data: bytes,
        content_type: str = "application/octet-stream",
    ) -> str:
        """Upload bytes and return a signed URL to append to ``artifacts``."""
        exp_id = _validate_path_segment(experiment_id, "experiment_id", allow_slash=False)
        safe_name = _validate_path_segment(name, "name", allow_slash=True)
        path = f"{self._user_id}/{exp_id}/{safe_name}"
        bucket = self._db.storage.from_(_BUCKET)
        bucket.upload(
            path,
            data,
            {"content-type": content_type, "upsert": "true"},
        )
        signed = bucket.create_signed_url(path, self._expires_in)
        # storage3 returns {"signedURL": ..., "signedUrl": ...}; older builds
        # used {"signed_url": ...}. Fall back to the object path if none present.
        if isinstance(signed, dict):
            return (
                signed.get("signedURL")
                or signed.get("signedUrl")
                or signed.get("signed_url")
                or path
            )
        return str(signed) or path
