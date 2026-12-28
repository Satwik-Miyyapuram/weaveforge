"use client";

import { useState, type FormEvent } from "react";
import { type VaultPage } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { Button } from "@/components/button";
import { InlineError } from "@/components/form-error";
import { TagChips } from "@/components/tag-chips";
import { runNoteAction } from "./run-note-action";
import { readyCore } from "@/lib/rust-core";
import { removeNoteTag } from "../../application/remove-note-tag";

export function NoteTagEditor({ page, onChanged }: { page: VaultPage; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const tags = readyCore().extractHashtags(page.body);

  async function removeTag(tag: string) {
    await runNoteAction(setBusy, setError, async () => {
      await removeNoteTag(getContainer().vault.manageVaultPage, page, tag);
      await onChanged();
    });
  }

  async function addTag(e: FormEvent) {
    e.preventDefault();
    const cleaned = draft.trim().replace(/^#+/, "").replace(/\s+/g, "-");
    if (!cleaned) { setAdding(false); return; }
    if (tags.includes(cleaned)) { setDraft(""); setAdding(false); return; }
    await runNoteAction(setBusy, setError, async () => {
      const sep = page.body.trim().length > 0 ? "\n\n" : "";
      const nextBody = `${page.body.trimEnd()}${sep}#${cleaned}`;
      await getContainer().vault.manageVaultPage.update(page.id, { body: nextBody, baseBody: page.body });
      setDraft("");
      setAdding(false);
      await onChanged();
    });
  }

  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
      <TagChips tags={tags} busy={busy} onRemove={(t) => void removeTag(t)} />
      {adding ? (
        <form onSubmit={(e) => void addTag(e)} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="tag-name"
            aria-label="New tag"
            autoFocus
            disabled={busy}
            style={{ width: 110, minHeight: 0, padding: "2px 6px", fontSize: "var(--fs-xs)" }}
            onKeyDown={(e) => { if (e.key === "Escape") { setAdding(false); setDraft(""); } }}
          />
          <Button type="submit" size="sm" variant="primary" disabled={busy || !draft.trim()}>Add</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setAdding(false); setDraft(""); }}>Cancel</Button>
        </form>
      ) : (
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAdding(true)}>
          + Add tag
        </Button>
      )}
      {error && <InlineError>{error}</InlineError>}
    </div>
  );
}
