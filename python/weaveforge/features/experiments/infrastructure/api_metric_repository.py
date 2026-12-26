from __future__ import annotations

from collections.abc import Iterable
from itertools import islice

from ....infrastructure.api_client import ApiClient
from ..domain.metric_point import MetricPoint
from .metric_row import metric_point_to_row

#: Points the ingest route accepts in one request (`metrics/limits.ts`).
#: A longer flush is sent as several requests rather than refused.
MAX_POINTS_PER_REQUEST = 5000


class ApiMetricRepository:
    """The write half of ``IMetricRepository``, over ``/api/sdk/metrics``.

    The SDK pushes curves; it does not draw them. The route is POST-only and the
    dashboard reads ``experiment_metrics`` through PostgREST directly, so no
    endpoint could implement ``history`` — read
    ``apps/relay/server/src/sdk_metrics.rs`` before adding one. Rather than
    invent a call, the read half refuses with a typed error (F4 of the pass-2
    review: a shipped adapter raised an unannounced ``NotImplementedError``).
    """

    def __init__(self, api: ApiClient) -> None:
        self._api = api

    def append(
        self, points: Iterable[MetricPoint], *, timeout: float | None = None
    ) -> None:
        # Stream chunks of MAX_POINTS_PER_REQUEST rather than materializing the
        # entire iterable into a single list in memory.
        it = iter(points)
        while chunk := [metric_point_to_row(p) for p in islice(it, MAX_POINTS_PER_REQUEST)]:
            self._api.post("/api/sdk/metrics", json={"points": chunk}, timeout=timeout)

    def clear(self, experiment_id: str) -> None:
        """Drop every stored point of one run, so a re-run starts its curves empty."""
        self._api.delete("/api/sdk/metrics", params={"experiment_id": experiment_id})

    def history(self, experiment_id: str, metric: str | None = None) -> list[MetricPoint]:
        raise MetricHistoryUnavailable(
            "Reading metric history over the SDK API is not implemented: "
            "apps/web/src/app/api/sdk/metrics/route.ts accepts POST only, and the "
            "dashboard reads experiment_metrics through PostgREST directly. Use a "
            "PostgrestMetricRepository where a database connection is available."
        )

    def capabilities(self) -> frozenset[str]:
        """The port members this adapter actually implements.

        The proactive form of the same answer: a caller can ask before it calls,
        where ``history()`` only reports the gap by raising.
        """
        return frozenset({"append", "clear"})


class MetricHistoryUnavailable(NotImplementedError):
    """The adapter cannot read metric history.

    Subclasses ``NotImplementedError`` so existing ``except NotImplementedError``
    callers keep working, while naming the condition for callers that want to
    handle it specifically.
    """
