/**
 * 0.9.12 files sharing: the owner's pick for each block both sides changed when
 * the shared copy is brought into the note file. Nothing is written until every
 * conflict has a pick; the body is built by the Rust core (resolveBlocks).
 */
import { useState } from "react";
import type { MergeBlock, MergePick } from "@weaveforge/wasm";

import { Button } from "@/components/button";
import { readyCore } from "@/lib/rust-core";

const PICKS: { pick: MergePick; label: string }[] = [
  { pick: "mine", label: "Keep mine" },
  { pick: "theirs", label: "Keep theirs" },
  { pick: "both", label: "Keep both" },
];

export function MergeView({
  blocks,
  onDone,
  onCancel,
}: {
  blocks: MergeBlock[];
  onDone: (text: string) => void;
  onCancel: () => void;
}) {
  const conflicts = blocks.filter((b) => b.kind === "conflict").length;
  const [picks, setPicks] = useState<(MergePick | undefined)[]>(() => Array(conflicts).fill(undefined));
  const ready = picks.every((p) => p !== undefined);

  const bringIn = () => {
    const text = readyCore().resolveBlocks(blocks, picks as MergePick[]);
    if (text !== null) onDone(text);
  };

  let nth = -1;
  return (
    <div className="merge-view">
      <p className="merge-intro">
        Your file and the shared copy changed the same lines. Pick what to keep for each part.
      </p>
      {blocks.map((block, i) => {
        if (block.kind === "same") return <pre key={i} className="merge-same">{block.lines.join("\n")}</pre>;
        const at = ++nth;
        return (
          <div key={i} className="merge-conflict">
            <div className="merge-sides">
              <div>
                <p className="merge-side-label">Your file</p>
                <pre>{block.mine.join("\n")}</pre>
              </div>
              <div>
                <p className="merge-side-label">Shared copy</p>
                <pre>{block.theirs.join("\n")}</pre>
              </div>
            </div>
            <div className="button-row">
              {PICKS.map(({ pick, label }) => (
                <Button
                  key={pick}
                  size="sm"
                  variant={picks[at] === pick ? "primary" : "secondary"}
                  aria-pressed={picks[at] === pick}
                  onClick={() => setPicks((all) => all.map((p, j) => (j === at ? pick : p)))}
                >
                  {label}
                </Button>
              ))}
            </div>
          </div>
        );
      })}
      <div className="button-row">
        <Button variant="cancel" onClick={onCancel}>Cancel</Button>
        <Button variant="primary" disabled={!ready} onClick={bringIn}>Bring in</Button>
      </div>
    </div>
  );
}
