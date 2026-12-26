"""Shared MetricPoint -> PostgREST/API row serialization."""

from __future__ import annotations

from typing import Any

from ..domain.metric_point import MetricPoint


def metric_point_to_row(point: MetricPoint) -> dict[str, Any]:
    """Serialize a :class:`MetricPoint` into the wire/database row shape."""
    return {
        "experiment_id": point.experiment_id,
        "metric": point.metric,
        "step": point.step,
        "value": point.value,
        "wall_time": point.wall_time,
    }
