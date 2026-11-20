"use client";

import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { ReaderAnnotationType } from "@weaveforge/core";
import { READER_ANNOTATION_COLORS } from "../application/parts";
import { commentKeyAction } from "../application/comment-key-action";
import { formatQuoteWithCitation } from "../application/reader-copy-format";
import { appendToTodaysLog } from "@/features/logbook/application/append-to-today";
import { copyText } from "@/lib/parts";
import { showToast } from "@/lib/toast";
import { Button, CloseButton } from "@/components/button";
import { ToolButton } from "@/components/controls";

/**
 * Where a selection sits in the scroller's content, in CSS pixels: the middle
 * of its box across, and its top and bottom. Content coordinates rather than
 * the window's, so a popover placed by them scrolls with the words.
 */
export interface SelectionAnchor {
  x: number;
  top: number;
  bottom: number;
  /** Too close to the top of the view to sit above the words: it sits under them. */
  below: boolean;
}

/** Room the popover needs above a selection before it goes under it instead. */
const ROOM_ABOVE = 56;
/** Gap between the words and the popover. */
const GAP = 10;
/** Gap between the popover and the scroller's edge. */
const EDGE = 8;

export function selectionAnchor(range: Range, scroller: HTMLElement): SelectionAnchor | null {
  return boxAnchor(range.getBoundingClientRect(), scroller);
}

/** The anchor for any box on screen: a selection's, or a tapped mark's. */
export function boxAnchor(box: DOMRect, scroller: HTMLElement): SelectionAnchor | null {
  if (box.width === 0 && box.height === 0) return null;
  const view = scroller.getBoundingClientRect();
  const top = box.top - view.top + scroller.scrollTop;
  return {
    x: box.left + box.width / 2 - view.left + scroller.scrollLeft,
    top,
    bottom: top + box.height,
    below: box.top - view.top < ROOM_ABOVE,
  };
}

const CREATE_ACTIONS = [
  { type: "highlight", label: "Highlight", path: "m9 11-6 6v3h9l3-3M22 12l-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" },
  { type: "underline", label: "Underline", path: "M6 4v6a6 6 0 0 0 12 0V4M4 20h16" },
] as const;
export const COMMENT_PATH = "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z";
const COPY_PATH = "M9 9h11v11H9zM5 15H4V4h11v1";
const LOG_PATH = "M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM9 9h6M9 13h4";

/**
 * Copies a quote with its citation. Authors and year are not passed to the
 * reader yet, so the citation is the paper's title only (accepted for 0.9.6).
 */
export async function copyQuoteCite(quote: string, title: string): Promise<void> {
  const ok = await copyText(formatQuoteWithCitation({ quote, title }));
  showToast(ok ? "Copied quote with citation" : "Could not copy to the clipboard");
}

/** Adds the quote with its citation to today's log entry. */
export async function addQuoteToLog(quote: string, title: string): Promise<void> {
  try {
    // Loaded on click: the container is not needed to draw the bar.
    const { getContainer } = await import("@/bootstrap");
    const done = await appendToTodaysLog(getContainer().logbook, formatQuoteWithCitation({ quote, title }));
    if (done) showToast("Added to today's log");
  } catch {
    showToast("Could not add to the log");
  }
}

// Drawn, not typed: icons keep the bar short, and the theme fonts render "×" as a speck.
export function Glyph({ d }: { d: string }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

interface SelectionCreateBarProps {
  at: SelectionAnchor;
  busy?: boolean;
  /** The colour a highlight is made in, and the Comment with it. */
  highlightColour?: string;
  /** The colour an underline is made in. */
  underlineColour?: string;
  /** Comment makes a highlight carrying the typed comment. */
  onCreate: (type: Extract<ReaderAnnotationType, "highlight" | "underline">, color: string, comment?: string) => void;
  onCancel: () => void;
  /** The selected words, for Copy quote + cite. */
  quote?: string;
  paperTitle?: string;
}

/**
 * What to make of a selection, raised over the words once the selection ends —
 * the mouse button up or the pen lifted. Colour comes from the palette.
 */
export function SelectionCreateBar({
  at,
  busy,
  highlightColour = READER_ANNOTATION_COLORS[0],
  underlineColour = READER_ANNOTATION_COLORS[0],
  onCreate,
  onCancel,
  quote,
  paperTitle,
}: SelectionCreateBarProps) {
  const [commenting, setCommenting] = useState(false);
  if (commenting) {
    return (
      <AnchoredBar at={at} label="Comment" className="pdf-reader-mark-bar">
        <div className="pdf-reader-pop-row">
          <CommentField
            placeholder="Comment on this…"
            initial=""
            busy={busy}
            onSave={(comment) => onCreate("highlight", highlightColour, comment)}
            onCancel={onCancel}
          />
        </div>
      </AnchoredBar>
    );
  }
  return (
    <AnchoredBar at={at} label="Create annotation">
      {CREATE_ACTIONS.map(({ type, label, path }) => (
        <CreateTool key={type} label={label} path={path} disabled={busy} onClick={() => onCreate(type, type === "highlight" ? highlightColour : underlineColour)} />
      ))}
      <CreateTool label="Comment" path={COMMENT_PATH} disabled={busy} onClick={() => setCommenting(true)} />
      {!!quote && (
        <>
          <CreateTool label="Copy quote + cite" path={COPY_PATH} disabled={busy} onClick={() => void copyQuoteCite(quote, paperTitle ?? "")} />
          <CreateTool label="Add to today's log" path={LOG_PATH} disabled={busy} onClick={() => void addQuoteToLog(quote, paperTitle ?? "")} />
        </>
      )}
      <span className="pdf-reader-create-vr" aria-hidden="true" />
      <CloseButton disabled={busy} onClick={onCancel} />
    </AnchoredBar>
  );
}

function CreateTool({ label, path, disabled, onClick }: { label: string; path: string; disabled?: boolean; onClick: () => void }) {
  return (
    <ToolButton label={label} disabled={disabled} onClick={onClick}>
      <Glyph d={path} />
    </ToolButton>
  );
}

/**
 * A comment box that grows with its text, and its Save. Enter saves, Shift+Enter
 * is a newline, Escape closes. The text lives here, so it survives re-renders of the bar.
 */
export function CommentField({
  placeholder,
  initial,
  busy,
  onSave,
  onCancel,
}: {
  placeholder: string;
  initial: string;
  busy?: boolean;
  onSave: (comment: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  // Resize to the content: collapse first so the box can shrink as well as grow.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);
  // The button is disabled while busy; Enter has to respect that too.
  const save = () => {
    if (!busy) onSave(text.trim());
  };
  return (
    <>
      <textarea
        ref={ref}
        className="pdf-reader-pop-input"
        aria-label="Comment"
        placeholder={placeholder}
        value={text}
        rows={1}
        style={{ resize: "none", overflow: "hidden" }}
        autoFocus
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (commentKeyAction({ key: e.key, shiftKey: e.shiftKey, composing: e.nativeEvent.isComposing }) === "submit") {
            e.preventDefault();
            save();
          }
          if (e.key === "Escape") onCancel();
        }}
      />
      <Button variant="primary" size="sm" disabled={busy} onClick={save}>
        Save
      </Button>
    </>
  );
}

/**
 * A bar raised over a box in the scroller's content, so it scrolls with what
 * it is about: centred on it, then kept inside the part of the scroller on screen.
 */
export function AnchoredBar({
  at,
  label,
  className,
  children,
}: {
  at: SelectionAnchor;
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () => {
      const scroller = el.offsetParent as HTMLElement | null;
      if (!scroller) return;
      const width = el.offsetWidth;
      const min = scroller.scrollLeft + EDGE;
      const max = Math.max(min, scroller.scrollLeft + scroller.clientWidth - width - EDGE);
      setLeft(Math.min(max, Math.max(min, at.x - width / 2)));
    };
    place();
    // The bar changes width when it turns into a comment field.
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(place);
    observer.observe(el);
    return () => observer.disconnect();
  }, [at.x]);
  const style: CSSProperties = {
    left: left ?? at.x,
    top: at.below ? at.bottom + GAP : at.top - GAP,
    visibility: left == null ? "hidden" : undefined,
  };

  return (
    <div
      ref={ref}
      className={`pdf-reader-create-bar${at.below ? " is-below" : ""}${className ? ` ${className}` : ""}`}
      role="toolbar"
      aria-label={label}
      style={style}
      // A press here must not clear or alter the selection it is about,
      // and must not bubble pointer events to the scroller.
      onPointerDown={(event) => {
        event.stopPropagation();
        if (!isField(event.target)) event.preventDefault();
      }}
      onPointerUp={(event) => {
        event.stopPropagation();
      }}
      onMouseDown={(event) => {
        event.stopPropagation();
        if (!isField(event.target)) event.preventDefault();
      }}
    >
      {children}
    </div>
  );
}

/** The comment field takes the press, so it can focus and place the caret. */
function isField(target: EventTarget): boolean {
  const tag = (target as Element).tagName;
  return tag === "INPUT" || tag === "TEXTAREA";
}
