import type {
  BibliographyAnnotationPull,
  BibliographyCredentials,
  IBibliographyIntegration,
  IPaperRepository,
  ISettingsRepository,
  ITagManager,
  Paper,
} from "@weaveforge/core";
import { isLocalMode } from "@/backend/providers/files/no-account-mode";
import { getDataClient, relayUrl } from "@/lib/parts";
import type { IZoteroLibrarySync, IZoteroExporter, IZoteroAnnotationPull } from "@/features/papers/domain/zotero";
import { toBibliographyAnnotationPull } from "@/features/papers/domain/zotero";
import { normalizeZoteroLibrary, zoteroHeaders, zoteroLibraryUrl } from "@/features/papers/infrastructure/parts-3";
import { typedCore } from "@/lib/rust-core";

export class ZoteroBibliographyIntegration implements IBibliographyIntegration {
  readonly providerId = "zotero";

  constructor(
    private readonly deps: {
      librarySync: IZoteroLibrarySync;
      exporter: IZoteroExporter;
      annotations: IZoteroAnnotationPull;
      papers: IPaperRepository;
      tags: ITagManager;
      settings: ISettingsRepository;
      fetchFn?: typeof fetch;
    },
  ) {}

  async syncLibrary() {
    return this.deps.librarySync.sync();
  }

  async pullAnnotations(): Promise<BibliographyAnnotationPull> {
    return toBibliographyAnnotationPull(await this.deps.annotations.pull());
  }

  async pushPaper(paper: Paper) {
    return this.deps.exporter.save(paper);
  }

  async removeRemotePaper(remoteKey: string) {
    await this.deps.exporter.remove(remoteKey);
  }

  async listCollections(credentials?: BibliographyCredentials) {
    // Prefer what the user has typed over what was last saved, so the picker
    // fills in while the connection dialog is still open.
    const typedKey = credentials?.["apiKey"]?.trim();
    const typedLibrary = credentials?.["library"]?.trim();
    let apiKey = typedKey;
    let library = typedLibrary;
    if (!apiKey || !library) {
      const s = await this.deps.settings.get();
      apiKey = apiKey || typedCore().getUserIntegrationField(s, "zotero", "apiKey");
      library = library || typedCore().getUserIntegrationField(s, "zotero", "library");
    }
    library = normalizeZoteroLibrary(library);
    if (!apiKey || !library) {
      // No cloud API key/library configured: on desktop, read collections
      // directly from Zotero on this computer so local-only users can still
      // scope their project to a specific collection without creating a key.
      try {
        const { desktop } = await import("@/lib/desktop/desktop-bridge");
        const bridge = desktop();
        if (!bridge || typeof bridge.zoteroLocal !== "function") return [];
        const { ZOTERO_LOCAL_API, ZOTERO_LOCAL_LIBRARY, zoteroLocalFetch } = await import(
          "@/features/papers/infrastructure/parts-2"
        );
        const res = await zoteroLocalFetch(bridge)(
          `${ZOTERO_LOCAL_API}/${ZOTERO_LOCAL_LIBRARY}/collections?limit=100`,
        );
        if (!res.ok) return [];
        const data = (await res.json()) as { key?: string; data?: { key?: string; name?: string } }[];
        return data
          .map((c) => ({ key: c.data?.key ?? c.key ?? "", name: c.data?.name ?? "" }))
          .filter((c) => c.key);
      } catch {
        return [];
      }
    }
    if (!this.deps.fetchFn) {
      // No account: there is no session to relay with, so there are no collections to list.
      if (isLocalMode()) return [];
      const { data: sessionData } = await getDataClient().auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) return [];
      const res = await fetch(relayUrl("/api/integrations/zotero/collections"), {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey, library }),
        cache: "no-store",
      });
      if (!res.ok) return [];
      const payload = (await res.json()) as { collections?: { key: string; name: string }[] };
      return payload.collections ?? [];
    }

    const res = await this.deps.fetchFn(`${zoteroLibraryUrl(library)}/collections?limit=100`, {
      headers: zoteroHeaders(apiKey),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { data?: { key: string; name: string } }[];
    return data
      .map((c) => ({ key: c.data?.key ?? "", name: c.data?.name ?? "" }))
      .filter((c) => c.key);
  }
}
