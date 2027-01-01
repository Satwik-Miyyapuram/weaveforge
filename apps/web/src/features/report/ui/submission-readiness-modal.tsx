"use client";

import { useState } from "react";
import type { Paper, ReportSection } from "@weaveforge/core";
import { Modal } from "@/components/modal";
import { Button } from "@/components/button";
import { Select } from "@/components/select";
import { showToast } from "@/lib/toast";
import {
  auditSubmissionReadiness,
  buildVenueLatexTemplate,
  VENUE_TEMPLATES,
  type VenueTemplateId,
} from "../application/submission-readiness";

/** Pre-submission checklist + venue-specific LaTeX template exporter for /report. */
export function SubmissionReadinessModal({
  sections,
  papers,
  onClose,
}: {
  sections: readonly ReportSection[];
  papers: readonly Paper[];
  onClose: () => void;
}) {
  const [venue, setVenue] = useState<VenueTemplateId>("neurips");
  const [title, setTitle] = useState("My Research Paper");
  const audit = auditSubmissionReadiness(sections, papers);
  const blockers = audit.findings.filter((f) => f.severity === "blocker");
  const warnings = audit.findings.filter((f) => f.severity === "warning");

  function copyVenueTex() {
    const tex = buildVenueLatexTemplate(venue, title, sections);
    void navigator.clipboard
      .writeText(tex)
      .then(() => showToast(`Copied ${venue.toUpperCase()} main.tex`))
      .catch(() => showToast("Clipboard unavailable"));
  }

  function downloadVenueTex() {
    const tex = buildVenueLatexTemplate(venue, title, sections);
    const blob = new Blob([tex], { type: "application/x-tex;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `main-${venue}.tex`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`Downloaded main-${venue}.tex`);
  }

  return (
    <Modal title="Pre-submission check & Venue LaTeX" onClose={onClose}>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }} data-testid="submission-readiness-modal">
        <div className="card" style={{ padding: 12, display: "flex", gap: 16, flexWrap: "wrap" }}>
          <div><strong>{audit.sectionCount}</strong> <span className="muted">sections</span></div>
          <div><strong>{audit.totalWords.toLocaleString()}</strong> <span className="muted">words</span></div>
          <div><strong>{audit.citedCount}</strong> <span className="muted">cited papers</span></div>
          <div><strong>{blockers.length}</strong> <span className="muted">blockers</span></div>
          <div><strong>{warnings.length}</strong> <span className="muted">warnings</span></div>
        </div>

        <div>
          <strong>Checklist</strong>
          {audit.findings.length === 0 ? (
            <p className="muted">No blockers or metadata warnings found — ready to export!</p>
          ) : (
            <ul style={{ margin: "8px 0 0", paddingLeft: 18, maxHeight: 190, overflowY: "auto" }}>
              {audit.findings.slice(0, 20).map((f, i) => (
                <li key={i} style={{ marginBottom: 4 }}>
                  <strong>[{f.severity === "blocker" ? "Blocker" : "Warning"}]</strong> {f.message}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="card" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
          <strong>Venue LaTeX template</strong>
          <input
            type="text"
            aria-label="Manuscript title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Paper or thesis title"
          />
          <Select aria-label="Venue LaTeX template" value={venue} onChange={(e) => setVenue(e.target.value as VenueTemplateId)}>
            {VENUE_TEMPLATES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label} — {t.description}
              </option>
            ))}
          </Select>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Button variant="primary" size="sm" onClick={copyVenueTex}>
              Copy venue main.tex
            </Button>
            <Button size="sm" onClick={downloadVenueTex}>
              Download main-{venue}.tex
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
