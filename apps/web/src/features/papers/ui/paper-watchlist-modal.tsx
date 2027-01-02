"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { PaperSummary } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { Modal } from "@/components/modal";
import { Button } from "@/components/button";
import { Chip } from "@/components/controls";
import { FormError } from "@/components/form-error";
import { formatError } from "@/lib/format-error";
import { showToast } from "@/lib/toast";
import {
  fetchWatchlistHits,
  loadWatchlist,
  saveWatchlist,
  type WatchlistHit,
  type WatchlistTopic,
} from "../application/paper-watchlist";

/**
 * Saved literature alerts: pin topics or authors, fetch newest OpenAlex papers
 * not yet in the library, and add or dismiss with one click.
 */
export function PaperWatchlistModal({
  projectId,
  existingPapers,
  onClose,
  onLibraryChanged,
}: {
  projectId?: string | null;
  existingPapers: readonly PaperSummary[];
  onClose: () => void;
  onLibraryChanged: () => void;
}) {
  const [topics, setTopics] = useState<WatchlistTopic[]>(() => loadWatchlist(projectId));
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<WatchlistHit[]>([]);
  const [busy, setBusy] = useState(false);
  const [addingId, setAddingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const persist = useCallback(
    (next: WatchlistTopic[]) => {
      setTopics(next);
      saveWatchlist(projectId, next);
    },
    [projectId],
  );

  const refresh = useCallback(
    async (list: readonly WatchlistTopic[]) => {
      abortRef.current?.abort();
      if (list.length === 0) {
        abortRef.current = null;
        setHits([]);
        setBusy(false);
        return;
      }
      const controller = new AbortController();
      abortRef.current = controller;
      setBusy(true);
      setError(null);
      try {
        const found = await fetchWatchlistHits(list, existingPapers, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setHits(found);
      } catch (err) {
        if (controller.signal.aborted) return;
        setError(formatError(err));
      } finally {
        if (!controller.signal.aborted) {
          setBusy(false);
        }
      }
    },
    [existingPapers],
  );

  useEffect(() => {
    void refresh(topics);
    // Only auto-refresh on modal mount or topic count change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topics.length]);

  function addTopic() {
    const clean = query.trim();
    if (!clean) return;
    if (topics.some((t) => t.query.toLowerCase() === clean.toLowerCase())) {
      setQuery("");
      return;
    }
    const next: WatchlistTopic[] = [
      ...topics,
      {
        id: `watch-${Date.now()}`,
        query: clean,
        createdAt: new Date().toISOString(),
        dismissedIds: [],
      },
    ];
    persist(next);
    setQuery("");
  }

  function removeTopic(id: string) {
    const next = topics.filter((t) => t.id !== id);
    persist(next);
  }

  function dismissHit(openalexId: string) {
    const next = topics.map((t) =>
      t.dismissedIds.includes(openalexId)
        ? t
        : { ...t, dismissedIds: [...t.dismissedIds, openalexId] },
    );
    persist(next);
    setHits((prev) => prev.filter((h) => h.openalexId !== openalexId));
  }

  async function addHit(hit: WatchlistHit) {
    setAddingId(hit.openalexId);
    setError(null);
    try {
      await getContainer().papers.addPaper.addManual({
        title: hit.title,
        authors: hit.authors,
        year: hit.year,
        doi: hit.doi,
        url: hit.url,
      });
      setHits((prev) => prev.filter((h) => h.openalexId !== hit.openalexId));
      showToast(`Added “${hit.title}” to library`);
      onLibraryChanged();
    } catch (err) {
      setError(`Could not add paper: ${formatError(err)}`);
    } finally {
      setAddingId(null);
    }
  }

  return (
    <Modal title="Paper watchlist" onClose={onClose}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }} data-testid="paper-watchlist-modal">
        <p className="muted" style={{ margin: 0 }}>
          Save topics or author names to check OpenAlex for newly published papers not yet in your library. Saved on this device.
        </p>
        <form
          style={{ display: "flex", gap: 8 }}
          onSubmit={(e) => {
            e.preventDefault();
            addTopic();
          }}
        >
          <input
            type="text"
            aria-label="Watchlist topic or author"
            placeholder="e.g. disentangled representations, graph neural networks"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={{ flex: 1 }}
          />
          <Button variant="primary" type="submit" disabled={!query.trim()}>
            Add alert
          </Button>
        </form>

        {topics.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            {topics.map((t) => (
              <Chip
                key={t.id}
                onRemove={() => removeTopic(t.id)}
                removeLabel={`Remove alert “${t.query}”`}
              >
                {t.query}
              </Chip>
            ))}
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void refresh(topics)}>
              {busy ? "Checking…" : "Check now"}
            </Button>
          </div>
        )}

        {error && <FormError>{error}</FormError>}

        {topics.length === 0 ? (
          <p className="muted">Add your first topic or author alert above to see new papers.</p>
        ) : busy && hits.length === 0 ? (
          <p className="muted">Checking OpenAlex for new papers…</p>
        ) : hits.length === 0 ? (
          <p className="muted">No new unadded papers found for your saved alerts.</p>
        ) : (
          <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 10, maxHeight: 360, overflowY: "auto" }}>
            {hits.map((hit) => (
              <li
                key={hit.openalexId}
                className="card"
                style={{ padding: 10, display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 10 }}
              >
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: "0.9rem", lineHeight: 1.3 }}>{hit.title}</div>
                  <div className="muted" style={{ fontSize: "0.78rem", marginTop: 2 }}>
                    {[
                      hit.authors[0] ? `${hit.authors[0]}${hit.authors.length > 1 ? " et al." : ""}` : null,
                      hit.year ? String(hit.year) : null,
                      hit.venue ?? null,
                      `alert: ${hit.matchedQuery}`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                </div>
                <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={addingId === hit.openalexId}
                    onClick={() => void addHit(hit)}
                  >
                    {addingId === hit.openalexId ? "Adding…" : "+ Add"}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => dismissHit(hit.openalexId)}>
                    Dismiss
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}
