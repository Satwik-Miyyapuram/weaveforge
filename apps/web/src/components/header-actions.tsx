/**
 * The header's actions (design rules §2): `+` creates the page's main thing,
 * `+▾` when there is more than one way to create, `⋯` holds everything else.
 * Icon only; the name lives in aria-label and the tooltip.
 */
import { IconButton } from "./button";
import { Menu, type MenuItem } from "./menu";
import { Popover } from "./popover";
import { MoreIcon, PlusIcon } from "./view-icons";

/** `+`: the page's one way to create. */
export function AddButton({ label, onClick, disabled, helpId }: { label: string; onClick: () => void; disabled?: boolean; helpId?: string }) {
  return (
    <IconButton label={label} tone="primary" onClick={onClick} disabled={disabled} data-help-id={helpId}>
      <PlusIcon />
    </IconButton>
  );
}

/** `+▾`: one primary button opening the ways to create. */
export function AddMenu({ label, items, disabled }: { label: string; items: MenuItem[]; disabled?: boolean }) {
  return (
    <Popover trigger="add" label={<PlusIcon />} ariaLabel={label} align="right" disabled={disabled}>
      {(close) => <Menu onClose={close} items={items} />}
    </Popover>
  );
}

/** `⋯`: the page's other actions. Nothing when there are none. */
export function MoreMenu({ items }: { items: MenuItem[] }) {
  if (!items.length) return null;
  return (
    <Popover trigger="icon" label={<MoreIcon />} ariaLabel="More actions" align="right">
      {(close) => <Menu onClose={close} items={items} />}
    </Popover>
  );
}
