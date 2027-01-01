"use client";

import { useState } from "react";
import { Modal } from "@/components/modal";
import { Button } from "@/components/button";
import { showToast } from "@/lib/toast";
import { delimitedToLatexTable, delimitedToMarkdownTable } from "../application/csv-table-convert";

/** Paste CSV/TSV from pandas, Excel, or terminal → instant Markdown or LaTeX booktabs table. */
export function TablePasteModal({ onClose }: { onClose: () => void }) {
  const [raw, setRaw] = useState("");
  const [caption, setCaption] = useState("");
  const md = raw.trim() ? delimitedToMarkdownTable(raw) : "";
  const tex = raw.trim() ? delimitedToLatexTable(raw, caption) : "";

  function copy(text: string, label: string) {
    if (!text) return;
    void navigator.clipboard
      .writeText(text)
      .then(() => showToast(`Copied ${label}`))
      .catch(() => showToast("Clipboard unavailable"));
  }

  return (
    <Modal title="Paste CSV / TSV → Markdown & LaTeX table" onClose={onClose}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }} data-testid="table-paste-modal">
        <p className="muted" style={{ margin: 0 }}>
          Paste comma- or tab-separated rows from pandas, Excel, or your terminal. Numeric columns are automatically right-aligned in LaTeX.
        </p>
        <textarea
          aria-label="CSV or TSV input"
          rows={5}
          value={raw}
          onChange={(e) => setRaw(e.target.value)}
          placeholder={"Model,Accuracy,Val_Loss\nBaseline,0.871,0.42\nOurs,0.912,0.34"}
          style={{ width: "100%", fontFamily: "monospace", padding: 8 }}
        />
        <input
          type="text"
          aria-label="Optional LaTeX caption"
          value={caption}
          onChange={(e) => setCaption(e.target.value)}
          placeholder="Optional LaTeX caption (e.g. Main results on dSprites)"
        />
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Button variant="primary" size="sm" disabled={!tex} onClick={() => copy(tex, "LaTeX table")}>
            Copy LaTeX (booktabs)
          </Button>
          <Button size="sm" disabled={!md} onClick={() => copy(md, "Markdown table")}>
            Copy Markdown table
          </Button>
        </div>
        {tex && (
          <pre style={{ margin: 0, padding: 10, fontSize: "0.78rem", maxHeight: 180, overflow: "auto", border: "1px solid var(--border)", borderRadius: 6 }}>
            {tex}
          </pre>
        )}
      </div>
    </Modal>
  );
}
