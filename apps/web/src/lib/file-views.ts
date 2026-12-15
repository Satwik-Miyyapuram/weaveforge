import type { ComponentType } from "react";

import { createRegistry } from "@/lib/contribution-registry";

/** A workspace file as a file view sees it: its whole text is `body`. */
export interface FileViewDoc {
  kind: string;
  id: string;
  title: string;
  path: string;
  body: string;
}

export interface FileViewProps {
  doc: FileViewDoc;
  /** Every document in the workspace, for views that link to others. */
  documents: readonly FileViewDoc[];
  /** Saves the file's new text; `base` is the text the edit started from. */
  onSave: (body: string, base: string | undefined) => unknown;
  onOpen: (doc: FileViewDoc) => void;
}

/** The view a file with extension `id` (e.g. ".canvas") opens in, instead of the note editor. */
export interface FileViewContribution {
  id: string;
  label: string;
  component: ComponentType<FileViewProps>;
}

export const fileViewRegistry = createRegistry<FileViewContribution>();

/**
 * Files the note repo lists as raw files even before any view registers:
 * the built-in views register when the workspace opens, after notes load.
 */
export const BUILTIN_FILE_EXTENSIONS: readonly string[] = [".canvas", ".base"];

/** Every extension the note repo lists as a raw file (its text is the page body). */
export function fileExtensions(views: readonly FileViewContribution[] = fileViewRegistry.list()): string[] {
  return [...new Set([...BUILTIN_FILE_EXTENSIONS, ...views.map((v) => v.id.toLowerCase())])];
}

/** The view a workspace document opens in, or undefined for a note. */
export function fileViewFor(
  doc: { kind: string; path: string },
  views: readonly FileViewContribution[] = fileViewRegistry.list(),
): FileViewContribution | undefined {
  if (doc.kind !== "vault_page") return undefined;
  const path = doc.path.toLowerCase();
  return views.find((v) => path.endsWith(v.id.toLowerCase()));
}

/** The raw-file extension `path` ends with, or undefined for a note. */
export function rawFileExtension(path: string, extensions: readonly string[] = fileExtensions()): string | undefined {
  const lower = path.toLowerCase();
  return extensions.find((ext) => lower.endsWith(ext));
}
