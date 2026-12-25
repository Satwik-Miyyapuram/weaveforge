import type { BackendConfig } from "@/backend/parts";
import { wireFileBackend } from "@/backend/providers/files/wire-file-backend";
import { NoAccountWorkspaceFs } from "@/backend/providers/files/no-account-fs";
import { DeviceSecretsStore } from "@/backend/device-secrets-store";
import { workspaceSettings } from "@/features/settings/application/workspace-settings";
import { composeFileBackend, type PersonalBackend } from "./with-file-repositories";
import { NoAccountCommentRepository, NoAccountMemberRepository } from "@/backend/providers/files/no-account-server-repos";
import { liveStripFollowups, showStripNotice } from "./paper-id-strip-followups";

/** The paper id strip without an account: nothing can be shared, so every stamped id goes. */
export function noAccountPaperIdStrip(projectContext: { projectId: string | null }) {
  return { isShared: async (_id: string) => false, onStripped: liveStripFollowups(projectContext), onNotice: showStripNotice };
}

/**
 * No-account mode (0.9.8): the personal repositories are file repositories over
 * the open folder, and org/sharing rows stay on PostgREST behind the org-table
 * and read-only guards, the same arrangement as the desktop file backend.
 */
export function wireNoAccountBackend(
  config: BackendConfig,
  projectContext: { projectId: string | null },
  pid: () => string | null,
): PersonalBackend {
  const fs = new NoAccountWorkspaceFs();
  return composeFileBackend({
    config,
    projectContext,
    pid,
    fs,
    buildFiles: ({ projectRoot }) =>
      wireFileBackend({
        fs,
        projectRoot,
        settings: workspaceSettings,
        secrets: new DeviceSecretsStore(),
        paperIdStrip: noAccountPaperIdStrip(projectContext),
      }),
    extra: () => ({
      // No session, so the server answers these with 401: answer locally instead.
      memberRepository: new NoAccountMemberRepository(),
      commentRepository: new NoAccountCommentRepository(),
    }),
  });
}