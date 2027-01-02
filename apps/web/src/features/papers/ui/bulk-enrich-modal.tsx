"use client";

import { useEffect, useRef, useState } from "react";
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

const SCAN_CONCURRENCY = 3;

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
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  function handleClose() {
    abortRef.current?.abort();
    onClose();
  }

  async function scan() {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setScanning(true);
    setError(null);
    try {
      const all = await getContainer().papers.listPapers();
      if (controller.signal.aborted || !mountedRef.current) return;
      const candidates = papersNeedingEnrichment(all).slice(0, 15);
      setScannedCount(candidates.length);
      const found: EnrichmentProposal[] = [];
      let cursor = 0;
      const workers = Array.from(
        { length: Math.min(SCAN_CONCURRENCY, candidates.length) },
        async () => {
          while (!controller.signal.aborted) {
            const idx = cursor++;
            if (idx >= candidates.length) return;
            const prop = await lookupEnrichmentForPaper(
              candidates[idx]!,
              (...args) => fetch(...args),
              controller.signal,
            );
            if (controller.signal.aborted) return;
            if (prop) found.push(prop);
          }
        },
      );
      await Promise.all(workers);
      if (controller.signal.aborted || !mountedRef.current) return;
      setProposals(found);
    } catch (err) {
      if (controller.signal.aborted || !mountedRef.current) return;
      setError(formatError(err));
    } finally {
      if (!controller.signal.aborted && mountedRef.current) {
        setScanning(false);
      }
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
        const patch: {
          year?: number;
          venue?: string;
          url?: string;
          doi?: string;
          openAccessPdf?: string;
        } = {};
        if (prop.patch.year && !existing.year) patch.year = prop.patch.year;
        if (prop.patch.venue && !existing.venue) patch.venue = prop.patch.venue;
        if (prop.patch.url && !existing.url) patch.url = prop.patch.url;
        if (prop.patch.doi && !existing.doi) patch.doi = prop.patch.doi;
        if (
          prop.patch.openAccessPdf &&
          prop.patch.openAccessPdf.startsWith("https://") &&
          !existing.metadata?.openAccessPdf
        ) {
          patch.openAccessPdf = prop.patch.openAccessPdf;
        }
        if (Object.keys(patch).length > 0) {
          await c.papers.updatePaper.enrichMetadata(prop.paperId, patch);
          updated += 1;
        }
      }
      if (!mountedRef.current) return;
      setProposals([]);
      if (updated > 0) {
        showToast(`Enriched ${updated} paper${updated === 1 ? "" : "s"}`);
        onChanged();
      } else {
        showToast("No applicable DOI or OA PDF updates were written");
      }
    } catch (err) {
      if (mountedRef.current) setError(formatError(err));
    } finally {
      if (mountedRef.current) setApplying(false);
    }
  }

  return (
    <Modal title="Enrich missing metadata & OA PDFs" onClose={handleClose}>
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
