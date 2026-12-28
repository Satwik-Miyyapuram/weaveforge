"use client";

/**
 * Text · Ink, then Preview: the one mode control a document shows, in the
 * Editor's path row and on a note's own page alike, so both offer the same
 * modes under the same icons. A mode the document cannot take is greyed, not
 * hidden, so the control keeps its shape from one document to the next.
 *
 * There is no PDF mode: a PDF is read and inked in one place, so it is Ink,
 * with Text greyed beside it.
 *
 * Preview is the rendered Markdown beside the text. In the Editor it is a tab of
 * its own, toggled from the toolbar (the caller passes `split={false}`); on a
 * page it is inline, beside or below the editor. The view toggles are their own
 * group, at the far end of a page's bar, and the side lives in that bar's More
 * (`usePreviewSideSection`), so the bar keeps one ⋯.
 *
 * Here rather than in the editor workspace because the Notes page uses it too,
 * and a feature reaching into another's `ui/` fails `check:solid`.
 */

import type { ReactNode } from "react";

import type { InkMenuSection } from "@/features/ink/ui/ink-bar-menus";
import { readyCore } from "@/lib/rust-core";
import { isMacPlatform } from "@/lib/parts";
import { readMdSplitSide, setMdSplitSide, useMdPreviewMode, type MdPreviewMode, type MdSplitSide } from "@/lib/hooks/use-md-preview-mode";
import { IconButton } from "./button";
import { HandwritingIcon, KeyboardIcon, SplitViewIcon } from "./view-icons";

export type DocumentModeName = "edit" | "ink";

const NAMES: Record<DocumentModeName, string> = { edit: "Text", ink: "Ink" };
// A keyboard and a handwritten stroke: a pencil read as "edit", a T as "font".
const ICONS: Record<DocumentModeName, () => ReactNode> = { edit: () => <KeyboardIcon />, ink: () => <HandwritingIcon /> };
const TITLES: Record<DocumentModeName, string> = {
  edit: "Edit the text",
  ink: "Ink — write by hand",
};

/** The mode segments: Text and Ink, always; each greyed when `modes` lacks it. */
export function modeOptions(modes: readonly DocumentModeName[]) {
  const shown: DocumentModeName[] = ["edit", "ink"];
  return shown.map((each) => ({
    value: each,
    label: ICONS[each](),
    ariaLabel: NAMES[each],
    title: TITLES[each],
    disabled: !modes.includes(each),
  }));
}

/** Preview renders Markdown, so only Text has one. */
export const canSplit = (mode: DocumentModeName) => mode === "edit";

/** A clean "Aa" prose glyph: Markdown marks hidden. Not an eye, which is Preview's. Same stroke set as `view-icons`. */
function VisualEditIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="vicon"
      aria-hidden={true}
    >
      <path d="M3.5 18 7.5 6l4 12M5 14h5" />
      <path d="M19.5 11.5v6.5M19.5 14.5a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" />
    </svg>
  );
}

/** Text · Ink. */
export function DocumentModeSwitch<M extends DocumentModeName>({
  modes,
  mode,
  onMode,
}: {
  modes: readonly M[];
  mode: M;
  onMode: (mode: M) => void;
}) {
  return (
    <span className="view-control">
      {/* Plain icons like the toolbar's; the current mode is the accent-coloured one. */}
      <span className="pane-mode" role="group" aria-label="Mode">
        {modeOptions(modes).map((o) => (
          <IconButton
            key={o.value}
            size="sm"
            label={o.ariaLabel}
            tip={o.title}
            aria-pressed={o.value === mode}
            disabled={o.disabled}
            onClick={() => onMode(o.value as M)}
          >
            {o.label}
          </IconButton>
        ))}
      </span>
    </span>
  );
}

/** Preview and Visual editing: how the text is shown, not which mode it is in. */
export function DocumentViewToggles({
  mode,
  split,
  visual,
  onVisual,
}: {
  mode: DocumentModeName;
  /** `false`: no Preview here (the Editor's toolbar has it). Otherwise Preview is inline on this page. */
  split?: false;
  /** Live Preview on/off; the button shows only in Text and only when the caller passes `onVisual`. */
  visual?: boolean;
  onVisual?: (on: boolean) => void;
}) {
  const [preview, setPreview] = useMdPreviewMode();
  const on = preview !== "off";
  const toggle = () => setPreview(on ? "off" : readMdSplitSide());
  // The icon shows where the preview opens: the open split's side, else the saved one.
  const splitSide: MdSplitSide = preview === "off" ? readMdSplitSide() : preview;
  return (
    <span className="view-control">
      {split !== false && (
        <IconButton
          size="sm"
          label="Preview"
          tip={`Preview ${splitSide === "below" ? "below" : "beside"} the text (${readyCore().shortcutLabel("⌘E", isMacPlatform())})`}
          aria-pressed={on && canSplit(mode)}
          disabled={!canSplit(mode)}
          onClick={toggle}
        >
          <SplitViewIcon side={splitSide} />
        </IconButton>
      )}
      {onVisual && mode === "edit" && (
        <IconButton size="sm" label="Visual editing" tip="Hide Markdown marks except where you type" aria-pressed={Boolean(visual)} onClick={() => onVisual(!visual)}>
          <VisualEditIcon />
        </IconButton>
      )}
    </span>
  );
}

/** More → Preview: beside or below, while an inline Preview is open on the text. */
export function previewSideSection(mode: DocumentModeName, preview: MdPreviewMode): InkMenuSection | undefined {
  if (preview === "off" || !canSplit(mode)) return undefined;
  const side = (each: MdSplitSide, label: string) => ({ label, checked: preview === each, onSelect: () => setMdSplitSide(each) });
  return { label: "Preview", items: [side("side", "Preview beside"), side("below", "Preview below")] };
}

export function usePreviewSideSection(mode: DocumentModeName): InkMenuSection | undefined {
  return previewSideSection(mode, useMdPreviewMode()[0]);
}
