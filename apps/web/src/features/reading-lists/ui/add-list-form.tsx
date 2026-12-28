"use client";

import { useId, useState } from "react";
import { useSubmit } from "@/lib/hooks/parts";
import type { ReadingList } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { Select } from "@/components/select";
import { LIST_COLOR_NAMES, LIST_COLOR_PRESETS } from "./list-ui";
import { FormError } from "@/components/form-error";
import { Swatch } from "@/components/controls";
import { Button } from "@/components/button";

/**
 * Add-list form. UI only: collects input and delegates to the manage use-case.
 * `parents` allows nesting the new list under an existing one (sublist).
 */
export function AddListForm({
  parents,
  defaultParentId = "",
  onAdded,
}: {
  parents: ReadingList[];
  /** Pre-picks "Sublist of" (the head's New sublist). */
  defaultParentId?: string;
  onAdded?: () => void;
}) {
  const fieldId = useId();
  const nameId = `${fieldId}-name`;
  const parentFieldId = `${fieldId}-parent`;
  const [name, setName] = useState("");
  const [parentId, setParentId] = useState(defaultParentId);
  const [color, setColor] = useState<string>(LIST_COLOR_PRESETS[0]);

  const { busy, error, submit } = useSubmit(async () => {
    await getContainer().readingLists.manageReadingList.createList({
      name,
      parentId: parentId || undefined,
      color,
    });
    setName("");
    onAdded?.();
  });

  return (
    <form className="card add-form" onSubmit={submit}>
      <div className="field-row">
        <div className="field">
          <label htmlFor={nameId}>List name</label>
          <input
            id={nameId}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Disentanglement"
            required
          />
        </div>
        <div className="field">
          <label htmlFor={parentFieldId}>Sublist of</label>
          <Select
            id={parentFieldId}
            value={parentId}
            onChange={(e) => setParentId(e.target.value)}
          >
            <option value="">None (top level)</option>
            {parents.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <div className="field">
        <span className="list-color-label">Color</span>
        <div className="list-color-picks" role="group" aria-label="List color">
          {LIST_COLOR_PRESETS.map((c, i) => (
            <Swatch key={c} label={LIST_COLOR_NAMES[i] ?? c} selected={color === c} colour={c} onClick={() => setColor(c)} />
          ))}
        </div>
      </div>
      {error && <FormError>{error}</FormError>}
      <Button type="submit" variant="primary" disabled={busy}>
        {busy ? "Creating…" : "Create"}
      </Button>
    </form>
  );
}
