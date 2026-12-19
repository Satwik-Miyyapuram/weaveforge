import type { AiAccessSettings, AiToolName } from "@weaveforge/core";

import type { getContainer } from "@/bootstrap";
import { typedCore } from "@/lib/rust-core";
import type { McpToolHost, dispatchMcpTool } from "@/features/ai-assistant/infrastructure/mcp-browser-relay";

type AiFacade = ReturnType<typeof getContainer>["aiAssistant"];
export type ModToolAi = Pick<AiFacade, "listSourceOptions" | "startSession">;

const SESSION_MINUTES = 60;
/** Renew this long before the grant ends, so a call never lands on an expired one. */
const RENEW_MARGIN_MS = 5 * 60_000;

export interface ModToolBridgeDeps {
  ai: ModToolAi;
  host: McpToolHost;
  workspaceName: string;
  /** The MCP tool layer; loaded on first use when not given. */
  dispatch?: typeof dispatchMcpTool;
  now?: () => number;
}

/**
 * A mod's `tools.call`: the MCP plugin's tool layer under a session of the
 * mod's own, over every source. A mod without `files:write` gets no proposal
 * kinds, so the tool layer itself refuses its suggestions too.
 */
export function createModToolBridge(deps: ModToolBridgeDeps) {
  const now = deps.now ?? Date.now;
  return (modId: string, { canWrite }: { canWrite: boolean }) => {
    const settings: AiAccessSettings = {
      enabled: true,
      readCategories: [...typedCore().aiReadCategories()],
      proposalKinds: canWrite ? [...typedCore().aiProposalKinds()] : [],
    };
    let session: { id: string; endsAt: number } | null = null;

    async function sessionId(): Promise<string> {
      if (session && now() < session.endsAt - RENEW_MARGIN_MS) return session.id;
      const sources = await deps.ai.listSourceOptions();
      const started = await deps.ai.startSession({
        workspaceName: `${deps.workspaceName} · mod ${modId}`,
        sourceIds: sources.map((source) => source.sourceId),
        settings,
        proposalCapabilities: settings.proposalKinds,
        ttlMinutes: SESSION_MINUTES,
      });
      session = { id: started.grant.id, endsAt: now() + SESSION_MINUTES * 60_000 };
      return session.id;
    }

    return async (name: AiToolName, input: Record<string, unknown>): Promise<unknown> => {
      const dispatch = deps.dispatch ?? (await import("@/features/ai-assistant/infrastructure/mcp-browser-relay")).dispatchMcpTool;
      return dispatch(deps.host, await sessionId(), settings, { tool: name, arguments: input });
    };
  };
}
