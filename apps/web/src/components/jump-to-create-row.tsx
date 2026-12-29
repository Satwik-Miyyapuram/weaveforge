import { RowButton } from "./controls";
/**
 * The palette's last resort: a search that finds nothing is often a note that
 * should exist. A blank query names no note, so it offers nothing.
 */
export function JumpToCreateRow({
  query,
  selected = false,
  onCreate,
}: {
  query: string;
  selected?: boolean;
  onCreate: () => void;
}) {
  const title = query.trim();
  if (!title) return null;
  return (
    <li role="option" aria-selected={selected}>
      <RowButton current={selected} onClick={onCreate}>
        Create note “{title}”
      </RowButton>
    </li>
  );
}
