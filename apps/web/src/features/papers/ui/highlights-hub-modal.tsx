"use client";

import { useEffect, useMemo, useState } from "react";
import { getContainer } from "@/bootstrap";
import { Modal } from "@/components/modal";
import { Button } from "@/components/button";
import { Chip } from "@/components/controls";
import { readyCore } from "@/lib/rust-core";
import { showToast } from "@/lib/toast";
import {
  collectAllPaperHighlights,
  filterHighlights,
  type HighlightEntry,
} from "../application/highlights-hub";

const PAGE_SIZE = 50;

/** Cross-paper Highlights & Annotations Hub modal on /papers. */
export function HighlightsHubModal({ onClose }: { onClose: () => void }) {
  const [entries, setEntries] = useState<HighlightEntry[] | null>(null);
  const [query, setQuery] = useState("");
  const [activeTag, setActiveTag] = useState<string | undefined>(undefined);
  const [limit, setLimit] = useState(PAGE_SIZE);

  useEffect(() => {
    let cancelled = false;
    void getContainer()
      .papers.listPapers()
      .then((papers) => {
        if (!cancelled) setEntries(collectAllPaperHighlights(papers));
      })
      .catch(() => {
        if (!cancelled) setEntries([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const allTags = useMemo(() => {
    if (!entries) return [];
    return Array.from(new Set(entries.flatMap((e) => e.tags))).slice(0, 12);
  }, [entries]);

  const visible = useMemo(
    () => (entries ? filterHighlights(entries, query, activeTag) : []),
    [entries, query, activeTag],
  );
  const shown = visible.slice(0, limit);
  const remaining = visible.length - shown.length;

  function copyQuote(e: HighlightEntry) {
    const text = readyCore().formatQuoteCiteClipboard(e.text, e.paperTitle);
    void navigator.clipboard
      .writeText(text)
      .then(() => showToast("Copied quote + [[cite]]"))
      .catch(() => showToast("Clipboard unavailable"));
  }

  return (
    <Modal title="All highlights & annotations" onClose={onClose}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }} data-testid="highlights-hub-modal">
        <input
          type="search"
          aria-label="Filter highlights"
          placeholder="Search highlights across all papers…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setLimit(PAGE_SIZE);
          }}
        />
        {allTags.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {allTags.map((tag) => (
              <Chip
                key={tag}
                pressed={activeTag === tag}
                onClick={() => {
                  setActiveTag((prev) => (prev === tag ? undefined : tag));
                  setLimit(PAGE_SIZE);
                }}
              >
                #{tag}
              </Chip>
            ))}
          </div>
        )}
        {entries === null ? (
          <p className="muted">Loading highlights…</p>
        ) : visible.length === 0 ? (
          <p className="muted">
            {entries.length === 0
              ? "No highlights saved across your papers yet. Select text in the PDF Reader or sync Zotero annotations to see them here."
              : "No highlights match your filter."}
          </p>
        ) : (
          <>
            <p className="muted" style={{ margin: 0, fontSize: "0.8rem" }}>
              {remaining > 0
                ? `Showing ${shown.length} of ${visible.length} highlights`
                : `${visible.length} ${visible.length === 1 ? "highlight" : "highlights"}`}
            </p>
            <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 10, maxHeight: 380, overflowY: "auto" }}>
              {shown.map((e) => (
                <li key={e.id} className="card" style={{ padding: 10, display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ fontSize: "0.88rem", lineHeight: 1.45 }}>“{e.text}”</div>
                  {e.comment && <div className="muted" style={{ fontSize: "0.8rem" }}>Note: {e.comment}</div>}
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span className="muted" style={{ fontSize: "0.78rem" }}>
                      {e.paperTitle}{e.page ? ` · p. ${e.page}` : ""}
                    </span>
                    <div style={{ display: "flex", gap: 6 }}>
                      <Button size="sm" variant="ghost" onClick={() => copyQuote(e)}>
                        Copy quote + cite
                      </Button>
                      <Button size="sm" href={e.href}>
                        Open page
                      </Button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
            {remaining > 0 && (
              <div style={{ display: "flex", justifyContent: "center" }}>
                <Button size="sm" variant="ghost" onClick={() => setLimit((n) => n + PAGE_SIZE)}>
                  Show more ({remaining} remaining)
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
