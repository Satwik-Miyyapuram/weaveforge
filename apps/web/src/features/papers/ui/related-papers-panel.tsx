"use client";

import { useState } from "react";
import type { PaperSummary } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { typedCore } from "@/lib/rust-core";
import { sanitizeExternalHref } from "@/lib/safe-external-href";
import { formatError } from "@/lib/format-error";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/button";
import type { RelatedKind } from "@/features/papers/application/parts-1";
import { showToast } from "@/lib/toast";
import { addRelatedHit, addRelatedHits, type RelatedAddDeps, type RelatedHit } from "./related-add";

/**
 * The seed is whatever the screen has open — the hydrated paper on the note
 * page, or a summary — and `fetchRelatedPapers` only reads its identifiers, so
 * the projection is enough here.
 */
export function RelatedPapersPanel({
  paper,
  library,
  onListChanged,
}: {
  paper: PaperSummary;
  /** The papers already loaded on the screen; read again only when absent. */
  library?: readonly PaperSummary[];
  /** Reloads the list behind the note. It must not close the note. */
  onListChanged?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState<RelatedKind>("related");
  const [hits, setHits] = useState<RelatedHit[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  async function findRelated(next: RelatedKind) {
    setBusy(true);
    setError(null);
    setMsg(null);
    setOpen(true);
    setKind(next);
    try {
      const { fetchRelatedPapers } = await import(
        "@/features/papers/application/parts-1"
      );
      const c = getContainer();
      const [papers, settings] = await Promise.all([
        library ? Promise.resolve(library) : c.papers.loadScreenData().then((s) => s.papers),
        c.settings.manageSettings.get(),
      ]);
      const found = await fetchRelatedPapers(paper, papers, {
        kind: next,
        apiKey: typedCore().getUserIntegrationField(settings, "semantic-scholar", "apiKey"),
        openAlexKey: typedCore().getUserIntegrationField(settings, "semantic-scholar", "openAlexKey"),
      });
      setHits(found);
      if (found.length === 0) setMsg(next === "citedBy" ? "No citing papers found." : "No related papers found.");
    } catch (err) {
      setError(formatError(err));
    } finally {
      setBusy(false);
    }
  }

  function addDeps(): RelatedAddDeps {
    const c = getContainer();
    return { addManual: (input) => c.papers.addPaper.addManual(input), addRelation: (plan) => c.graph.addRelation.add(plan) };
  }

  async function addHit(hit: RelatedHit) {
    setBusy(true);
    setError(null);
    try {
      await addRelatedHit(addDeps(), kind, paper.id, hit);
      setMsg(`Added “${hit.title}”`);
      setHits((prev) => prev.filter((h) => h.title !== hit.title));
      onListChanged?.();
    } catch (err) {
      setError(formatError(err));
    } finally {
      setBusy(false);
    }
  }

  async function addAll() {
    setBusy(true);
    setError(null);
    try {
      const { added, failed } = await addRelatedHits(addDeps(), kind, paper.id, hits);
      const done = new Set(added.map((h) => h.title));
      setHits((prev) => prev.filter((h) => !done.has(h.title)));
      if (added.length > 0) onListChanged?.();
      showToast(
        failed.length === 0
          ? `Added ${added.length} paper${added.length === 1 ? "" : "s"}`
          : `Added ${added.length}; ${failed.length} could not be added`,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="related-papers">
      <Button disabled={busy} onClick={() => void findRelated("related")}>
        {busy ? "Finding…" : "Find related papers"}
      </Button>
      <Button disabled={busy} onClick={() => void findRelated("citedBy")} title="Papers that cite this one, most cited first">
        Cited by
      </Button>
      {open && (
        <div className="related-papers-panel">
          {error && <FormError>{error}</FormError>}
          {msg && <p className="muted">{msg}</p>}
          {hits.length > 1 && (
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void addAll()}>
              Add all {hits.length}
            </Button>
          )}
          <ul className="related-papers-list">
            {hits.map((h) => {
              const safeUrl = sanitizeExternalHref(h.url);
              return (
                <li key={`${h.doi ?? h.arxivId ?? h.title}`}>
                  <strong className="related-paper-title">{h.title}</strong>
                  <p className="muted related-paper-meta">
                    {h.authors.slice(0, 3).join(", ")}
                    {h.authors.length > 3 ? " et al." : ""}
                    {h.year ? ` · ${h.year}` : ""}
                    {typeof h.citationCount === "number"
                      ? ` · ${h.citationCount.toLocaleString()} citation${h.citationCount === 1 ? "" : "s"}`
                      : ""}
                  </p>
                  {safeUrl ? (
                    <a
                      className="related-paper-url"
                      href={safeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={safeUrl}
                    >
                      {safeUrl}
                    </a>
                  ) : (
                    <p className="muted related-paper-url">No URL available</p>
                  )}
                  <div className="related-paper-actions">
                    {safeUrl && (
                      <Button variant="link"
                        href={safeUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Open paper
                      </Button>
                    )}
                    <Button variant="ghost" size="sm" disabled={busy} onClick={() => void addHit(h)}>
                      Add to library
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
