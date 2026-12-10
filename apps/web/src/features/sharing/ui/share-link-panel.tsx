"use client";

import { formatError } from "@/lib/format-error";
import { localOffset } from "@/lib/parts-1";
import { useCallback, useEffect, useState } from "react";
import { type ShareLink, type ShareableType } from "@weaveforge/core";
import { readyCore } from "@/lib/rust-core";
import { getContainer } from "@/bootstrap";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/button";
import { copyText } from "@/lib/toast/parts";

function formatExpiry(iso: string): string {
  return readyCore().formatDate(iso, localOffset(iso));
}

export function ShareLinkPanel({
  resourceType,
  resourceId,
}: {
  resourceType: ShareableType;
  resourceId: string;
}) {
  const [links, setLinks] = useState<ShareLink[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdUrl, setCreatedUrl] = useState<string | null>(null);

  const enabled = getContainer().sharing.shareLinksEnabled(resourceType, resourceId);

  const reload = useCallback(async () => {
    if (!enabled) return;
    setLinks(await getContainer().sharing.listShareLinks(resourceType, resourceId));
  }, [enabled, resourceType, resourceId]);

  useEffect(() => {
    reload().catch((e: unknown) => setError(formatError(e)));
  }, [reload]);

  if (!enabled) return null;

  async function createLink() {
    setBusy(true);
    setError(null);
    setCreatedUrl(null);
    try {
      const { urlToken } = await getContainer().sharing.createShareLink({
        resourceType,
        resourceId,
      });
      const url = `${window.location.origin}/link?t=${encodeURIComponent(urlToken)}`;
      setCreatedUrl(url);
    } catch (e) {
      setError(formatError(e));
      setBusy(false);
      return;
    }
    // Own try: a reload failure after a created link is not a create failure.
    try {
      await reload();
    } catch (e) {
      setError(formatError(e));
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    setBusy(true);
    setError(null);
    try {
      await getContainer().sharing.revokeShareLink({ id });
      // The copy-now URL may be the one just revoked: never leave a dead link showing (P2-246).
      setCreatedUrl(null);
      await reload();
    } catch (e) {
      setError(formatError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="share-links-fold">
      <summary className="settings-group">
        Public link{links.length > 0 ? ` (${links.length} active)` : ""}
      </summary>
      <div className="share-links">
        <p className="share-link-expiry-hint">
          New links expire after {readyCore().shareLinkDefaultTtlDays()} days by default.
        </p>
        {error && <FormError>{error}</FormError>}
        {createdUrl && (
          <div className="share-link-created">
            <p className="muted">Copy this link now — the token is not shown again.</p>
            <code className="share-link-url" data-testid="share-link-url">{createdUrl}</code>
            <Button variant="ghost" size="sm" onClick={() => void copyText(createdUrl, "Link copied")}>
              Copy link
            </Button>
          </div>
        )}
        {links.length > 0 && (
          <ul className="share-link-list">
            {links.map((link) => (
              <li key={link.id} className="share-link-row">
                <span className="muted">view-only link</span>
                {link.createdAt ? (
                  <span className="muted">{readyCore().formatDate(link.createdAt, localOffset(link.createdAt))}</span>
                ) : null}
                {link.expiresAt ? (
                  <span className="share-link-expiry-hint">expires {formatExpiry(link.expiresAt)}</span>
                ) : null}
                <Button variant="danger"
               
                  size="sm"
                  disabled={busy}
                  onClick={() => void revoke(link.id)}
                >
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        )}
        {links.length > 0 && (
          <p className="share-link-expiry-hint">
            Revoking stops new people opening a link. People who already opened it keep access; remove them above.
          </p>
        )}
        <Button disabled={busy} onClick={() => void createLink()}>
          {busy ? "Creating…" : "Create view link"}
        </Button>
      </div>
    </details>
  );
}
