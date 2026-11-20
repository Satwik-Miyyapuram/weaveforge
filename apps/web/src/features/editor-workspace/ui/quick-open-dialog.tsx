"use client";

import { useMemo, useState } from "react";

import { Modal } from "@/components/modal";
import { NavIcon } from "@/app/nav-icon";
import { isCommitEnter as isPickEnter } from "@/lib/parts";
import {
  groupResults,
  kindIcon,
  paintedOrder,
  quickOpenResults,
  stepCursor,
  titleOf,
} from "@weaveforge/wasm";
import type { WorkspaceTreeNode } from "@weaveforge/wasm";
import { OptionButton } from "@/components/controls";
import { filterItems, quickOpenMode, type QuickOpenItem, type QuickOpenMode } from "../application/quick-open-mode";

/** A row of a prefixed list (`#`, `@`, `>`); picking it runs it. */
export type PaletteAction = QuickOpenItem & { run: (options: { split: boolean }) => void };

/**
 * The Ctrl/Cmd-P palette.
 *
 * Enter opens in the focused pane; Ctrl-Enter opens in a new split, which is
 * the fastest way to get two documents side by side without touching the mouse.
 * A leading `#`, `@` or `>` lists tags, headings or commands from `extras`
 * instead; a prefix with no list behind it is searched as a file name.
 */
export function QuickOpenDialog({
  documents,
  extras,
  onPick,
  onClose,
}: {
  documents: readonly WorkspaceTreeNode[];
  extras?: Partial<Record<Exclude<QuickOpenMode, "files">, readonly PaletteAction[]>>;
  onPick: (node: WorkspaceTreeNode, options: { split: boolean }) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);

  const { mode, term } = quickOpenMode(query);
  const list = mode === "files" ? undefined : extras?.[mode];
  const actions = useMemo(() => (list ? filterItems(list, term) : null), [list, term]);
  const results = useMemo(() => (actions ? [] : quickOpenResults(documents, query)), [actions, documents, query]);
  // The arrows walk the rows as painted (grouped), not in score order.
  const painted = useMemo(() => paintedOrder(results), [results]);
  const count = actions ? actions.length : results.length;
  const active = Math.min(cursor, Math.max(count - 1, 0));

  const runAction = (action: PaletteAction, split: boolean) => {
    onClose();
    action.run({ split });
  };

  return (
    <Modal variant="palette" title="Open document" onClose={onClose} className="quick-open">
      <input
        className="quick-open-input search-input"
        value={query}
        placeholder="Go to file — # tag, @ heading, > command"
        aria-label="Search documents"
        onChange={(event) => {
          setQuery(event.target.value);
          setCursor(0);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setCursor((c) => stepCursor(c, 1, count));
            return;
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            setCursor((c) => stepCursor(c, -1, count));
            return;
          }
          if (isPickEnter(event)) {
            const split = event.ctrlKey || event.metaKey;
            if (actions) {
              const action = actions[active];
              if (!action) return;
              event.preventDefault();
              runAction(action, split);
              return;
            }
            const picked = painted[active];
            if (!picked) return;
            event.preventDefault();
            onPick(picked.node, { split });
          }
        }}
      />
      <ul className="quick-open-results" role="listbox" aria-label="Matching documents">
        {actions ? (
          actions.length === 0 ? (
            <li className="muted quick-open-empty">Nothing matches “{term}”.</li>
          ) : (
            actions.map((action, index) => (
              <li key={action.key} role="presentation">
                <OptionButton selected={index === active}
                  onMouseEnter={() => setCursor(index)}
                  onClick={(event) => runAction(action, event.ctrlKey || event.metaKey)}
                >
                  <span className="quick-open-title">{action.label}</span>
                  {action.detail ? <span className="quick-open-path">{action.detail}</span> : null}
                </OptionButton>
              </li>
            ))
          )
        ) : results.length === 0 ? (
          <li className="muted quick-open-empty">Nothing matches “{query}”.</li>
        ) : (
          // Results are grouped by kind, in root order, so Notes, Papers,
          // Lists and Report hits do not interleave. The index is into the
          // painted order, so arrows walk the whole list top to bottom.
          groupResults(results).map((group) => (
            <li key={group.kind} role="presentation">
              <p className="quick-open-group" aria-hidden="true">
                {group.label}
              </p>
              <ul className="quick-open-group-rows" role="presentation">
                {group.results.map((result) => {
                  // Matched by key: the wasm grouping hands back copies, so
                  // object identity would never find the row.
                  const index = painted.findIndex((hit) => hit.node.key === result.node.key);
                  return (
                    <li key={result.node.key} role="presentation">
                      <OptionButton selected={index === active}
                        onMouseEnter={() => setCursor(index)}
                        onClick={(event) =>
                          onPick(result.node, { split: event.ctrlKey || event.metaKey })
                        }
                      >
                        <span className="quick-open-kind" aria-hidden="true">
                          <NavIcon name={kindIcon(result.node.kind)} />
                        </span>
                        <span className="quick-open-title">{titleOf(result.node)}</span>
                        {/* The path is the match target, so the characters
                            that matched are the ones worth marking. The
                            scorer has computed these indices since the
                            palette shipped; nothing rendered them. */}
                        <span className="quick-open-path">
                          {highlight(result.node.path, result.matched)}
                        </span>
                      </OptionButton>
                    </li>
                  );
                })}
              </ul>
            </li>
          ))
        )}
      </ul>
    </Modal>
  );
}

/** Wrap the matched characters of `text` in `<mark>`, in order. */
function highlight(text: string, matched: readonly number[]): React.ReactNode {
  if (matched.length === 0) return text;
  const positions = new Set(matched);
  const out: React.ReactNode[] = [];
  let buffer = "";
  const flush = (key: number) => {
    if (buffer) out.push(<span key={`t${key}`}>{buffer}</span>);
    buffer = "";
  };
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (positions.has(index)) {
      flush(index);
      out.push(<mark key={`m${index}`}>{char}</mark>);
    } else {
      buffer += char;
    }
  }
  flush(text.length);
  return out;
}
