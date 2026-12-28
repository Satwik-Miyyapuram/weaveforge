/**
 * The ink host's own types: what the host is handed, apart from its state.
 *
 * Extracted from `ink-host.tsx` so the host's file is the wiring and the
 * render, and the contract it serves is readable on its own — the hygiene
 * gate's split, named for the piece.
 */

import type { ReactNode } from "react";
import type { InkRecogniser, InkRecognitionHints } from "@weaveforge/core";

import type { PenHaptics } from "../application/parts-4";
import type { InkChunkStore, InkStoredPage } from "../application/parts-1";
import type { InkBoardView } from "./ink-board-layer";
import type { InkMenuAction, InkMenuSection } from "./ink-bar-menus";
import type { InkNoteBackup } from "./use-ink-note-store";

/** A page as the host holds it: the sidecar's view of it. */
export type InkHostPage = InkStoredPage;

/** What the host needs from the container; the ink facade satisfies it. */
export interface InkHostDeps {
  chunks: InkChunkStore;
  /** Where a page background lives (§4.8): the vault's attachments. */
  assets: {
    upload(ownerId: string, blob: Blob, ext: string): Promise<string>;
    fetchBlob(path: string): Promise<Blob>;
  };
  recogniser: () => Promise<InkRecogniser | null>;
  hints: () => Promise<InkRecognitionHints>;
  /** The pen's actuator, where the platform can drive one; `null` elsewhere. */
  haptics?: () => Promise<PenHaptics | null>;
  /** Where a paged note is copied before it moves to flowing; without it, no note moves. */
  backup?: InkNoteBackup;
}

export interface InkHostProps {
  /** The note whose sidecar holds the pages. */
  noteId: string;
  /** The note's title, which names its printed and exported pages. */
  title?: string;
  /** The note's body: the ink header and the recognised text layer. */
  body: string;
  deps: InkHostDeps;
  /** The page the note opens on, 0-based. */
  initialPage?: number;
  /** Where the body goes when a page, the order or the text layer changes. */
  onSave?: (body: string) => Promise<void>;
  /**
   * The paper this note belongs to, when the sheet is a paper's Notes tab.
   *
   * Its figures and inline images are `paperimg:` blobs behind the papers
   * facade rather than the vault's attachments, so without the id the sheet can
   * fetch none of them.
   */
  paperId?: string | null;
  /**
   * A board (the canvas page): one square page `size` units a side, with no
   * page switcher, and the owner's cards drawn over the ink by `layer`. Its
   * owner's own menu sections and controls join the ink bar. Its owner's
   * `history` shares the bar's Undo and Redo: `inkSteps` hears the ink
   * page's step counts, and `undo` and `redo` return true when the owner
   * took the step instead of the ink.
   */
  board?: {
    size: number;
    layer: (view: InkBoardView) => ReactNode;
    insertItems?: readonly InkMenuAction[];
    moreSections?: readonly InkMenuSection[];
    barEnd?: ReactNode;
    history?: {
      canUndo: boolean;
      canRedo: boolean;
      inkSteps: (undo: number, redo: number) => void;
      undo: () => boolean;
      redo: () => boolean;
    };
  };
}
