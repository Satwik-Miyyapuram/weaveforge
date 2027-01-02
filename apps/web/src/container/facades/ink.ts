/**
 * Ink notes: where a note's stroke chunks live, and which engine reads them.
 *
 * The chunk store is routed per call — the `<name>.ink/` folder beside the note
 * when a workspace folder is open, the encrypted asset bucket otherwise — so an ink note follows the
 * same rule as every other page: on disk if there is a disk, in the vault if
 * not. The recogniser is chosen once per session by core's selector, in §5.2's
 * order, from the candidates this build can offer. Every candidate reads on this
 * machine; there is no longer one that can be switched on to send strokes away.
 */

import {
  selectInkRecogniser,
  type InkRecogniser,
  type InkRecognitionHints,
} from "@weaveforge/core";
import { readyCore } from "@/lib/rust-core";

import type { InkChunkStore } from "@/features/ink/application/parts-1";
import type { PenHaptics } from "@/features/ink/application/parts-4";
import type { DesktopBridge } from "@/lib/desktop/desktop-bridge";

/** The slice of the vault's asset store a page background needs. */
export interface InkAssetStore {
  upload(ownerId: string, blob: Blob, ext: string): Promise<string>;
  fetchBlob(path: string): Promise<Blob>;
}

export class InkFacade {
  private selected: Promise<InkRecogniser | null> | null = null;
  private hapticsProbe: Promise<PenHaptics | null> | null = null;
  private boundAssets: InkAssetStore | null = null;

  constructor(
    private readonly deps: {
      chunks: InkChunkStore;
      /** Where a page background (an inserted PDF page, §4.8) is kept: the vault's attachments. */
      assets: InkAssetStore;
      bridge: () => DesktopBridge | null;
      /** Titles the vocabulary hints are built from. */
      vocabulary: () => Promise<readonly (readonly string[])[]>;
      /** The Settings switch for pen haptics; on when absent. */
      hapticsOn?: () => boolean;
      /** Copies a note's body and chunks aside before it moves to flowing; throws when it cannot. */
      backup?: (noteId: string, body: string, chunks: ReadonlyMap<string, Uint8Array>) => Promise<void>;
    },
  ) {}

  get chunks(): InkChunkStore {
    return this.deps.chunks;
  }

  get backup() {
    return this.deps.backup;
  }

  /**
   * The store's methods, bound: the host hands `assets.fetchBlob` to hooks
   * as a bare function, and a class method called without its receiver
   * loses `this.blobs` (the same trap 7c63a64 closed for the recogniser).
   * Built once, so a hook keyed on the function does not refetch per render.
   */
  get assets(): InkAssetStore {
    if (!this.boundAssets) {
      const store = this.deps.assets;
      this.boundAssets = {
        upload: store.upload.bind(store),
        fetchBlob: store.fetchBlob.bind(store),
      };
    }
    return this.boundAssets;
  }

  /** Every engine this build knows of, available or not, for the settings panel. */
  async candidates(): Promise<InkRecogniser[]> {
    const { inkRecogniserCandidates } = await import("@/features/ink/application/recognisers");
    return inkRecogniserCandidates({ bridge: this.deps.bridge });
  }

  /**
   * The engine for this session, probed once and kept (§5.2). `null` means no
   * engine is available here, and the bar says so rather than failing a run.
   */
  recogniser(): Promise<InkRecogniser | null> {
    this.selected ??= this.candidates().then(selectInkRecogniser);
    return this.selected;
  }

  /** Forget the choice, for when the opt-in changes. */
  reset(): void {
    this.selected = null;
  }

  /**
   * The pen's haptics (ink-native-bridges.md §4), where the desktop app's OS
   * can drive them; `null` everywhere else. Probed once: the answer is the
   * machine's, not the note's.
   */
  haptics(): Promise<PenHaptics | null> {
    // Read on each call, not cached: the pen asks when an ink page opens, so a change applies from the next one.
    if (this.deps.hapticsOn && !this.deps.hapticsOn()) return Promise.resolve(null);
    this.hapticsProbe ??= (async () => {
      const bridge = this.deps.bridge();
      if (!bridge || typeof bridge.inkHapticsAvailable !== "function")
        return null;
      try {
        if (!(await bridge.inkHapticsAvailable())) return null;
        const { createPenHaptics } = await import("@/features/ink/application/parts-4");
        return createPenHaptics(bridge);
      } catch {
        return null;
      }
    })();
    return this.hapticsProbe;
  }

  /** The hints handed to an engine: the workspace's titles and keys, capped. */
  async hints(
    lang = typeof navigator !== "undefined" && navigator.language ? navigator.language : "en",
  ): Promise<InkRecognitionHints> {
    let sources: readonly (readonly string[])[] = [];
    try {
      sources = await this.deps.vocabulary();
    } catch {
      sources = [];
    }
    return { vocabulary: readyCore().inkVocabularyHints(sources), lang };
  }
}
