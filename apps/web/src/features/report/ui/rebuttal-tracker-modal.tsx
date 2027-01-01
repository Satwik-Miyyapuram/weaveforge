"use client";

import { useMemo, useState } from "react";
import type { ReportSection } from "@weaveforge/core";
import { Modal } from "@/components/modal";
import { Button } from "@/components/button";
import { Select } from "@/components/select";
import { showToast } from "@/lib/toast";
import {
  exportRebuttalLetter,
  loadRebuttals,
  saveRebuttals,
  type RebuttalItem,
  type RebuttalStatus,
} from "../application/rebuttal-tracker";

/** Reviewer / Supervisor rebuttal & revision response tracker modal on /report. */
export function RebuttalTrackerModal({
  projectId,
  sections,
  onClose,
}: {
  projectId?: string | null;
  sections: readonly ReportSection[];
  onClose: () => void;
}) {
  const [items, setItems] = useState<RebuttalItem[]>(() => loadRebuttals(projectId));
  const [reviewer, setReviewer] = useState("Reviewer 1");
  const [code, setCode] = useState("R1.1");
  const [comment, setComment] = useState("");
  const [linkedSectionId, setLinkedSectionId] = useState("");

  const sectionTitles = useMemo(
    () => new Map(sections.map((s) => [s.id, s.sectionNo ? `${s.sectionNo} ${s.title}` : s.title])),
    [sections],
  );

  function persist(next: RebuttalItem[]) {
    setItems(next);
    saveRebuttals(projectId, next);
  }

  function addItem() {
    if (!comment.trim()) return;
    const next: RebuttalItem[] = [
      ...items,
      {
        id: `reb-${Date.now()}`,
        reviewer: reviewer.trim() || "Reviewer 1",
        code: code.trim() || `R${items.length + 1}`,
        comment: comment.trim(),
        response: "",
        status: "open",
        linkedSectionId: linkedSectionId || undefined,
        updatedAt: new Date().toISOString(),
      },
    ];
    persist(next);
    setComment("");
  }

  function updateItem(id: string, patch: Partial<RebuttalItem>) {
    persist(items.map((it) => (it.id === id ? { ...it, ...patch, updatedAt: new Date().toISOString() } : it)));
  }

  function removeItem(id: string) {
    persist(items.filter((it) => it.id !== id));
  }

  function copyLetter(format: "markdown" | "latex") {
    const out = exportRebuttalLetter(items, format, sectionTitles);
    if (!out) {
      showToast("Add at least one reviewer comment first.");
      return;
    }
    void navigator.clipboard
      .writeText(out)
      .then(() => showToast(`Copied ${format === "latex" ? "LaTeX" : "Markdown"} response letter`))
      .catch(() => showToast("Clipboard unavailable"));
  }

  return (
    <Modal title="Reviewer & Rebuttal tracker" onClose={onClose}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }} data-testid="rebuttal-tracker-modal">
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <input
            type="text"
            aria-label="Reviewer name"
            value={reviewer}
            onChange={(e) => setReviewer(e.target.value)}
            placeholder="Reviewer 1"
            style={{ width: 130 }}
          />
          <input
            type="text"
            aria-label="Comment code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="R1.1"
            style={{ width: 80 }}
          />
          <Select aria-label="Linked report section" value={linkedSectionId} onChange={(e) => setLinkedSectionId(e.target.value)}>
            <option value="">Link section (optional)</option>
            {sections.map((s) => (
              <option key={s.id} value={s.id}>
                {s.sectionNo ? `${s.sectionNo} ${s.title}` : s.title}
              </option>
            ))}
          </Select>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <input
            type="text"
            aria-label="Reviewer comment"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder="Paste reviewer or supervisor comment…"
            style={{ flex: 1 }}
          />
          <Button variant="primary" size="sm" disabled={!comment.trim()} onClick={addItem}>
            Add comment
          </Button>
        </div>

        {items.length > 0 && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Button size="sm" onClick={() => copyLetter("markdown")}>
              Copy Markdown letter
            </Button>
            <Button size="sm" variant="ghost" onClick={() => copyLetter("latex")}>
              Copy LaTeX letter
            </Button>
          </div>
        )}

        {items.length === 0 ? (
          <p className="muted">No reviewer comments logged yet.</p>
        ) : (
          <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 10, maxHeight: 320, overflowY: "auto" }}>
            {items.map((it) => (
              <li key={it.id} className="card" style={{ padding: 10, display: "flex", flexDirection: "column", gap: 6 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <strong>{it.reviewer} · {it.code}</strong>
                  <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    <Select
                      aria-label={`Status for ${it.code}`}
                      value={it.status}
                      onChange={(e) => updateItem(it.id, { status: e.target.value as RebuttalStatus })}
                    >
                      <option value="open">Open</option>
                      <option value="drafting">Drafting</option>
                      <option value="addressed">Addressed</option>
                    </Select>
                    <Button size="sm" variant="ghost" onClick={() => removeItem(it.id)}>
                      Remove
                    </Button>
                  </div>
                </div>
                <div className="muted" style={{ fontSize: "0.85rem" }}>{it.comment}</div>
                <textarea
                  aria-label={`Response for ${it.code}`}
                  value={it.response}
                  onChange={(e) => updateItem(it.id, { response: e.target.value })}
                  placeholder="Draft your response…"
                  rows={2}
                  style={{ width: "100%", padding: 6 }}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}
