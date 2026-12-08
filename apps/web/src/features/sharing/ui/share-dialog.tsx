"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { Member, Share, ShareableType, ShareAccess } from "@weaveforge/core";
import { readyCore } from "@/lib/rust-core";
import { getContainer } from "@/bootstrap";
import { useProfile } from "@/features/org/profile";
import { Modal } from "@/components/modal";
import { Select } from "@/components/select";
import { MemberPicker } from "./member-picker";
import { ShareLinkPanel } from "./share-link-panel";
import { formatError } from "@/lib/format-error";
import { collabRelayOrigin } from "@/lib/parts";
import { runShareAction } from "./share-action";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/button";
import { SharingLaterNotice } from "./sharing-later-notice";

/**
 * Manage who an item (or all of a type, when `resourceId` is null) is shared
 * with. Lists current recipients with their access level (editable/revocable)
 * and adds new ones via the lab-directory picker. Access defaults to "comment".
 * Access is enforced by RLS — sharing grants database read/comment/edit; there
 * is no key exchange (client E2EE was dropped).
 */
export function ShareDialog(props: ShareDialogProps) {
  // Files workspaces share one note, paper or experiment at a time (over the relay); the rest is not built yet.
  if (getContainer().workspace.filesMode) {
    // Files-mode shares go over the relay; without one a file path would reach the org share table.
    const relay = Boolean(collabRelayOrigin());
    if (!relay || !readyCore().filesModeCanShare(props.resourceType, props.resourceId)) {
      return <SharingLaterNotice title={props.title} onClose={props.onClose} oneAtATime={relay} />;
    }
    // An experiment goes as a read-only snapshot: view only, and no link.
    const snapshot = readyCore().filesModeSharesSnapshot(props.resourceType);
    return <ManageShareDialog {...props} links={!snapshot} viewOnly={snapshot} />;
  }
  return <ManageShareDialog {...props} links viewOnly={false} />;
}

type ShareDialogProps = {
  resourceType: ShareableType;
  resourceId: string | null;
  projectId?: string | null;
  title: string;
  onClose: () => void;
};

function ManageShareDialog({
  resourceType,
  resourceId,
  projectId,
  title,
  onClose,
  links,
  viewOnly,
}: ShareDialogProps & { links: boolean; viewOnly: boolean }) {
  const { profile } = useProfile();
  const activeProjectId = projectId ?? getContainer().projects.context.projectId;
  const [members, setMembers] = useState<Member[]>([]);
  const [shares, setShares] = useState<Share[]>([]);
  const [toAdd, setToAdd] = useState<string[]>([]);
  const [access, setAccess] = useState<ShareAccess>(viewOnly ? "view" : "comment");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isBlanket = readyCore().isBlanketShare(resourceId);
  const supportsEdit = readyCore().shareSupportsEditAccess(resourceType, resourceId);

  const reload = useCallback(async () => {
    setShares(await getContainer().sharing.manageSharing.listForResource(resourceType, resourceId));
  }, [resourceType, resourceId]);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [dir] = await Promise.all([
          getContainer().sharing.listDirectory(),
          reload(),
        ]);
        if (alive) setMembers(dir.filter((m) => m.id !== profile?.id));
      } catch (e) {
        if (alive) setError(formatError(e));
      }
    })();
    return () => {
      alive = false;
    };
  }, [reload, profile?.id]);

  const nameOf = useMemo(() => {
    const map = new Map(members.map((m) => [m.id, m.fullName ?? m.email ?? "someone with no name set"]));
    // A share can name a person the directory does not list — they left, they
    // came in through a view link, or the listing has not loaded. Their id tells
    // the reader nothing; the relay's name for them does, else saying so.
    return (id: string, named?: string) => map.get(id) ?? named ?? "someone outside your lab";
  }, [members]);

  const sharedIds = new Set(shares.map((s) => s.recipientId));
  const candidates = members.filter((m) => !sharedIds.has(m.id));

  const canGrant = toAdd.length > 0 && (!isBlanket || activeProjectId != null);

  const ui = { setBusy, setError };

  async function grantSelected() {
    if (isBlanket && !activeProjectId) {
      setError("Select a project before blanket sharing.");
      return;
    }
    // Each person is unpicked as their grant lands and the list reloads either
    // way, so a failure part-way shows who now has access (P2-243).
    await runShareAction(async () => {
      try {
        for (const recipientId of toAdd) {
          await getContainer().sharing.manageSharing.grant({ recipientId, resourceType, resourceId, access });
          setToAdd((p) => p.filter((x) => x !== recipientId));
        }
      } finally {
        await reload();
      }
    }, ui);
  }

  // The row's select is controlled by the stored share, so a refused change
  // leaves it showing the access the recipient still has.
  async function changeAccess(s: Share, next: ShareAccess) {
    await runShareAction(async () => {
      await getContainer().sharing.manageSharing.grant({
        recipientId: s.recipientId,
        resourceType,
        resourceId,
        access: next,
      });
      await reload();
    }, ui);
  }

  async function revoke(s: Share) {
    await runShareAction(async () => {
      await getContainer().sharing.manageSharing.revoke(s.id);
      await reload();
    }, ui);
  }

  // One order everywhere: view, comment, edit (D-16); edit only where it applies.
  const accessOptions = readyCore()
    .enumOptions("shareAccess")
    .filter((o) => (viewOnly ? o.value === "view" : supportsEdit || o.value !== "edit"));
  return (
    <Modal title={title} onClose={onClose}>
      {error && <FormError>{error}</FormError>}
      {isBlanket && !activeProjectId && (
        <FormError>Select a project to blanket-share.</FormError>
      )}

      <div className="share-current">
        {shares.length === 0 ? (
          <p className="muted">Not shared with anyone yet.</p>
        ) : (
          <ul className="share-list">
            {shares.map((s) => (
              <li key={s.id} className="share-row">
                <span className="share-name">{nameOf(s.recipientId, s.recipientName)}</span>
                <Select
                  className="share-access"
                  value={s.access}
                  disabled={busy}
                  onChange={(e) => void changeAccess(s, e.target.value as ShareAccess)}
                >
                  {accessOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </Select>
                <Button variant="danger" size="sm" disabled={busy} onClick={() => void revoke(s)}>Remove</Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="share-add">
        <h4 className="settings-group">Add people</h4>
        <MemberPicker
          members={candidates}
          allShared={members.length > 0 && candidates.length === 0}
          selected={toAdd}
          onToggle={(id) => setToAdd((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))}
        />
        <div className="share-add-foot">
          <div className="field share-permission">
            <label htmlFor="share-permission">Permission</label>
            <Select
              id="share-permission"
              className="share-access"
              value={access}
              onChange={(e) => setAccess(e.target.value as ShareAccess)}
              aria-describedby="share-permission-help"
            >
              {accessOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </Select>
          </div>
          <span className="share-add-submit">
            <Button variant="primary" disabled={busy || !canGrant} onClick={() => void grantSelected()}>
              {busy ? "Sharing…" : toAdd.length > 0 ? `Share (${toAdd.length})` : "Share"}
            </Button>
          </span>
        </div>
        <p id="share-permission-help" className="muted share-permission-help">
          View can read. Comment can read and comment.{supportsEdit ? " Edit can change it too." : ""}
        </p>
      </div>

      {links && resourceId && <ShareLinkPanel resourceType={resourceType} resourceId={resourceId} />}
    </Modal>
  );
}
