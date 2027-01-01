"use client";

import { useState } from "react";
import type { Paper } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { Modal } from "@/components/modal";
import { Button } from "@/components/button";
import { FormError } from "@/components/form-error";
import { formatError } from "@/lib/format-error";
import { showToast } from "@/lib/toast";
import {
  lookupEnrichmentForPaper,
  papersNeedingEnrichment,
  type EnrichmentProposal,
} from "../application/bulk-enrich";

/** Batch metadata & open-access PDF enricher modal (OpenAlex, no API key required). */
export function BulkEnrichModal({
  onClose,
  onChanged,
}: {
  onClose: () => void;
  onChanged: () => void;
}) {
  const [scanning, setScanning] = useState(false);
  const [applying, setApplying] = useState(false);
  const [scannedCount, setScannedCount] = useState<number | null>(null);
  const [proposals, setProposals] = useState<EnrichmentProposal[]>([]);
  const [error, setError] = useState<string | null>(null);

  async function scan() {
    setScanning(true);
    setError(null);
    try {
      const all = await getContainer().papers.listPapers();
      const candidates = papersNeedingEnrichment(all).slice(0, 15);
      setScannedCount(candidates.length);
      const found: EnrichmentProposal[] = [];
      for (const paper of candidates) {
        const prop = await lookupEnrichmentForPaper(paper);
        if (prop) found.push(prop);
      }
      setProposals(found);
    } catch (err) {
      setError(formatError(err));
    } finally {
      setScanning(false);
    }
  }

  async function applyAll() {
    setApplying(true);
    setError(null);
    let updated = 0;
    try {
      const c = getContainer();
      const all = await c.papers.listPapers();
      const byId = new Map<string, Paper>(all.map((p) => [p.id, p]));
      for (const prop of proposals) {
        const existing = byId.get(prop.paperId);
        if (!existing) continue;
        if (prop.patch.doi && !existing.doi) {
          await c.papers.updatePaper.setIdentifiers(prop.paperId, {
            doi: prop.patch.doi,
            arxivId: existing.arxivId,
          });
        }
        if (prop.patch.openAccessPdf && prop.patch.openAccessPdf.startsWith("https://")) {
          await c.papers.updatePaper.setPdfSource(prop.paperId, prop.patch.openAccessPdf);
        }
        updated += 1;
      }
      setProposals([]);
      showToast(`Enriched ${updated} paper${updated === 1 ? "" : "s"}`);
      onChanged();
    } catch (err) {
      setError(formatError(err));
    } finally {
      setApplying(false);
    }
  }

  return (
    <Modal title="Enrich missing metadata & OA PDFs" onClose={onClose}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }} data-testid="bulk-enrich-modal">
        <p className="muted" style={{ margin: 0 }}>
          Scans papers missing a venue, year, DOI, or open-access PDF link and looks them up on OpenAlex (free, no key needed).
        </p>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="primary" disabled={scanning || applying} onClick={() => void scan()}>
            {scanning ? "Scanning OpenAlex…" : "Scan library"}
          </Button>
          {proposals.length > 0 && (
            <Button disabled={applying || scanning} onClick={() => void applyAll()}>
              {applying ? "Applying…" : `Apply ${proposals.length} update${proposals.length === 1 ? "" : "s"}`}
            </Button>
          )}
        </div>
        {error && <FormError>{error}</FormError>}
        {scannedCount !== null && !scanning && proposals.length === 0 && (
          <p className="muted">
            {scannedCount === 0
              ? "Every paper already has venue, year, DOI, and URL!"
              : `Scanned ${scannedCount} paper(s); no additional OpenAlex metadata found.`}
          </p>
        )}
        {proposals.length > 0 && (
          <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 8, maxHeight: 300, overflowY: "auto" }}>
            {proposals.map((p) => (
              <li key={p.paperId} className="card" style={{ padding: 10 }}>
                <div style={{ fontWeight: 600, fontSize: "0.9rem" }}>{p.paperTitle}</div>
                <div className="muted" style={{ fontSize: "0.8rem" }}>Will fill: {p.fields.join(" · ")}</div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}
