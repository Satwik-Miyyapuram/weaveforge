/**
 * 0.9.12 files sharing: shown to the owner above a shared note. The shared copy
 * lives on the relay and the file stays as it was; this merges the copy into the
 * file (three-way, see bring-in.ts), through the merge view when both changed
 * the same lines. Stopping sharing first asks what the file should keep, then
 * hands the editor the file's body so it goes on as a plain note. History lists
 * kept versions of the shared copy; putting one back is an ordinary edit to it.
 */
import { useState } from "react";
import type { MergeBlock } from "@weaveforge/wasm";

import { Button } from "@/components/button";
import { recordDate } from "@/components/record";
import type { NoteBringIn } from "../application/bring-in";
import type { ShareVersion, VersionReason } from "../application/share-history";
import { MergeView } from "./merge-view";

type State =
  | { kind: "idle"; message?: string }
  | { kind: "busy" }
  | { kind: "choosing" }
  | { kind: "history"; versions: ShareVersion[] }
  | { kind: "picking"; blocks: MergeBlock[]; shared: string; thenStop: boolean };

export function BringInBar({
  bringIn,
  sharedText,
  replaceShared,
  onStopped,
}: {
  bringIn: NoteBringIn;
  sharedText: () => string;
  /** Puts `text` in the shared copy as one edit everyone sees. */
  replaceShared: (text: string) => void;
  /** The note is no longer shared; `body` is its file now. The bar unmounts after this. */
  onStopped: (body: string) => void;
}) {
  const [state, setState] = useState<State>({ kind: "idle" });

  // Stopping ends with onStopped, not a message: the editor drops the bar.
  const run = async (work: () => Promise<string | null>) => {
    setState({ kind: "busy" });
    try {
      const message = await work();
      if (message !== null) setState({ kind: "idle", message });
    } catch (e) {
      setState({ kind: "idle", message: failed(e) });
    }
  };

  const stop = async () => {
    onStopped(await bringIn.stop());
    return null;
  };

  const write = (text: string, shared: string, thenStop: boolean) =>
    run(async () => {
      await bringIn.apply(text, shared);
      return thenStop ? stop() : "Brought the shared changes into your file.";
    });

  const start = async (thenStop: boolean) => {
    // The text is read once, so the base moves to exactly what was merged.
    const shared = sharedText();
    setState({ kind: "busy" });
    try {
      const plan = await bringIn.plan(shared);
      if (!plan) setState({ kind: "idle", message: "This note is not shared any more." });
      else if (plan.kind === "clean") await write(plan.text, shared, thenStop);
      else setState({ kind: "picking", blocks: plan.blocks, shared, thenStop });
    } catch (e) {
      setState({ kind: "idle", message: failed(e) });
    }
  };

  const keepShared = () => {
    const shared = sharedText();
    void write(shared, shared, true);
  };

  const history = () =>
    run(async () => {
      setState({ kind: "history", versions: await bringIn.versions() });
      return null;
    });

  const putBack = (version: ShareVersion) =>
    run(async () => {
      replaceShared(await bringIn.restore(version.id, sharedText()));
      return `Put back the version from ${when(version.at)}.`;
    });

  if (state.kind === "history") {
    return (
      <div className="collab-bring-in">
        <p className="muted">
          {state.versions.length ? "Versions of the shared copy. Putting one back keeps the copy now as a version too." : "No versions kept yet."}
        </p>
        <ul className="collab-versions">
          {state.versions.map((version) => (
            <li key={version.id} className="collab-version">
              <span>{when(version.at)} · {REASONS[version.reason]}</span>
              <Button size="sm" variant="secondary" onClick={() => void putBack(version)}>Put back</Button>
            </li>
          ))}
        </ul>
        <Button size="sm" variant="cancel" onClick={() => setState({ kind: "idle" })}>Close</Button>
      </div>
    );
  }
  if (state.kind === "picking") {
    return (
      <MergeView
        blocks={state.blocks}
        onDone={(text) => void write(text, state.shared, state.thenStop)}
        onCancel={() => setState({ kind: "idle" })}
      />
    );
  }
  if (state.kind === "choosing") {
    return (
      <div className="collab-bring-in">
        <p className="muted">Stop sharing this note? The shared copy is deleted. What should your file keep?</p>
        <div className="button-row">
          <Button size="sm" onClick={() => void start(true)}>Merge, then stop</Button>
          <Button size="sm" onClick={() => void run(stop)}>Keep my file</Button>
          <Button size="sm" onClick={keepShared}>Keep the shared copy</Button>
          <Button size="sm" variant="cancel" onClick={() => setState({ kind: "idle" })}>Keep sharing</Button>
        </div>
      </div>
    );
  }
  const busy = state.kind === "busy";
  return (
    <div className="collab-bring-in">
      <p className="muted">Shared copy. Your file stays as it was until you bring the changes in.</p>
      <div className="button-row">
        <Button size="sm" disabled={busy} onClick={() => void start(false)}>Bring changes in</Button>
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => setState({ kind: "choosing" })}>
          Stop sharing
        </Button>
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => void history()}>History</Button>
      </div>
      {state.kind === "idle" && state.message ? <p role="status">{state.message}</p> : null}
    </div>
  );
}

const REASONS: Record<VersionReason, string> = {
  shared: "When sharing started",
  opened: "When you opened it",
  "bring-in": "Before bringing in",
  restore: "Before putting a version back",
};

/** The shared date (D-01) plus the time, since versions from one day differ by it. */
function when(at: Date): string {
  return `${recordDate(at.toISOString())}, ${at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`;
}

function failed(e: unknown): string {
  return `Could not finish: ${e instanceof Error ? e.message : String(e)}`;
}
