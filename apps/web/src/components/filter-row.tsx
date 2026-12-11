"use client";

import { useState, type ReactNode } from "react";
import { MultiSelect } from "@/components/multi-select";
import { Button } from "./button";
import { Chip } from "./controls";
import { Modal, ModalActions } from "./modal";
import { FilterIcon } from "./view-icons";

/** Chips drawn before the rest fold into "+N others", keeping the row short. */
const SHOWN_CHIPS = 2;

export type FilterFacet = {
  id: string;
  /** Button text, e.g. "Tags". */
  label: string;
  /** Put before an active value's chip, e.g. "List: ". */
  chipPrefix?: string;
  /** The empty choice, e.g. "Any list"; defaults to "Any <label>". */
  anyLabel?: string;
  values: string[];
  onChange: (next: string[]) => void;
  options: { value: string; label: string }[];
};

/**
 * The filter row Papers and Notes share: a dropdown per facet, the active
 * values as removable chips (the first few; the rest fold into "+N others"),
 * a clear link, then `children` (e.g. a layout switch). `lead` (a sort select)
 * goes before the facets.
 * A facet with no options is left out.
 * A phone shows only `search` and a "Filters" button; the button opens a
 * sheet with the facets and `children`, closed by `resultsLabel`.
 */
export function FilterRow({
  label,
  facets,
  lead,
  children,
  helpId,
  search,
  resultsLabel = "Done",
}: {
  label: string;
  facets: FilterFacet[];
  lead?: ReactNode;
  children?: ReactNode;
  helpId?: string;
  search?: { value: string; onChange: (next: string) => void; label: string };
  resultsLabel?: string;
}) {
  const [sheetOpen, setSheetOpen] = useState(false);
  const shown = facets.filter((f) => f.options.length > 0);
  const chips = shown.flatMap((f) =>
    f.values.map((v) => ({
      key: `${f.id}:${v}`,
      label: `${f.chipPrefix ?? ""}${f.options.find((o) => o.value === v)?.label ?? "removed"}`,
      remove: () => f.onChange(f.values.filter((x) => x !== v)),
    })),
  );
  const hidden = chips.slice(SHOWN_CHIPS);
  return (
    <div className="filter-row" role="group" aria-label={label} data-help-id={helpId}>
      {lead}
      {shown.map((f) => (
        <MultiSelect
          key={f.id}
          id={f.id}
          className="filter-select"
          values={f.values}
          onChange={f.onChange}
          allLabel={f.label}
          ariaLabel={`Filter by ${f.label.toLowerCase()}`}
          options={f.options}
        />
      ))}
      {chips.slice(0, SHOWN_CHIPS).map((c) => (
        <FilterChip key={c.key} label={c.label} onRemove={c.remove} />
      ))}
      {hidden.length > 0 && (
        <Chip title={hidden.map((c) => c.label).join(", ")}>
          +{hidden.length} {hidden.length === 1 ? "other" : "others"}
        </Chip>
      )}
      {chips.length > 0 && (
        <Button variant="ghost" size="sm" onClick={() => shown.forEach((f) => f.onChange([]))}>
          Clear
        </Button>
      )}
      {children}
      <div className="filter-phone">
        {search && (
          <input
            className="search-input"
            type="search"
            value={search.value}
            onChange={(e) => search.onChange(e.target.value)}
            placeholder={search.label}
            aria-label={search.label}
          />
        )}
        <Button aria-haspopup="dialog" onClick={() => setSheetOpen(true)}>
          <FilterIcon />
          {chips.length > 0 ? `Filters · ${chips.length}` : "Filters"}
        </Button>
      </div>
      {sheetOpen && (
        <Modal title="Filters" onClose={() => setSheetOpen(false)} className="filter-sheet">
          <FilterSheetBody facets={shown} resultsLabel={resultsLabel} onClose={() => setSheetOpen(false)} lead={lead}>
            {children}
          </FilterSheetBody>
        </Modal>
      )}
    </div>
  );
}

/** The phone sheet's contents: `lead`, each facet under its label, `children`, then Reset and the results button. */
export function FilterSheetBody({
  facets,
  resultsLabel,
  onClose,
  lead,
  children,
}: {
  facets: FilterFacet[];
  resultsLabel: string;
  onClose: () => void;
  lead?: ReactNode;
  children?: ReactNode;
}) {
  const shown = facets.filter((f) => f.options.length > 0);
  return (
    <>
      <div className="filter-sheet-fields">
        {lead}
        {shown.map((f) => (
          <div key={f.id} className="filter-sheet-field">
            <label className="filter-sheet-label" htmlFor={`${f.id}-sheet`}>
              {f.label}
            </label>
            <MultiSelect
              id={`${f.id}-sheet`}
              values={f.values}
              onChange={f.onChange}
              allLabel={f.anyLabel ?? `Any ${f.label.toLowerCase()}`}
              ariaLabel={`Filter by ${f.label.toLowerCase()}`}
              options={f.options}
            />
          </div>
        ))}
        {children}
      </div>
      <ModalActions>
        <Button variant="ghost" onClick={() => shown.forEach((f) => f.onChange([]))}>
          Reset
        </Button>
        <Button variant="primary" onClick={onClose}>
          {resultsLabel}
        </Button>
      </ModalActions>
    </>
  );
}

function FilterChip({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <Chip onRemove={onRemove} removeLabel={`Remove filter ${label}`}>
      {label}
    </Chip>
  );
}
