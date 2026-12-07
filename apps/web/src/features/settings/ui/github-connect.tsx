"use client";

import { useEffect, useRef, useState } from "react";
import type { DesktopGithubCode, DesktopGithubConnected } from "@/lib/desktop/desktop-bridge";
import { Button } from "@/components/button";
import { FormError } from "@/components/form-error";
import { formatError } from "@/lib/format-error";
import {
  cancelGithubConnect,
  finishGithubConnect,
  githubConnectUploads,
  startGithubConnect,
  uploadWorkspace,
} from "@/features/workspace/application/parts-2";
import { onWebGithubInstall, webGithubInstallUrl } from "@/features/workspace/application/web-github";

type Upload = "uploading" | "synced" | "failed";

/**
 * One click to sync with GitHub: show the device code, open GitHub's page for
 * it, wait while the shell polls, name the private repo it made, then upload
 * the workspace to it at once. The user may name the repo; left empty, it is
 * `<GitHub name>-weaveforge`. A failed upload shows why, with Retry. When
 * GitHub refused the stored token, says so and offers Reconnect, which keeps
 * the same repo unless a new name is typed. The token never reaches the page. In a browser, which has
 * no shell, the page signs in itself and only remembers the repo: there is no
 * folder to upload, and the token stays in memory.
 */
export function GithubConnect({
  onConnected,
  extra,
  needsReconnect = false,
}: {
  onConnected?: (connected: DesktopGithubConnected) => void;
  /** Buttons beside Connect GitHub while idle, such as Skip. */
  extra?: React.ReactNode;
  /** GitHub refused the stored token: ask for a new sign-in. */
  needsReconnect?: boolean;
}) {
  const [code, setCode] = useState<DesktopGithubCode | null>(null);
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState<DesktopGithubConnected | null>(null);
  const [upload, setUpload] = useState<Upload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [repoName, setRepoName] = useState("");
  // Bumped by Cancel and unmount, so a late answer from an old wait is dropped.
  const turn = useRef(0);
  // True while the shell polls GitHub for a device code.
  const waiting = useRef(false);
  // In a browser, the GitHub App's install page while sign-in waits for it.
  const [installUrl, setInstallUrl] = useState<string | null>(webGithubInstallUrl);

  useEffect(() => onWebGithubInstall(setInstallUrl), []);

  useEffect(
    () => () => {
      turn.current += 1;
      // Leaving mid-flow must stop the shell's poll too (P2-239).
      if (waiting.current) void cancelGithubConnect().catch(() => undefined);
      waiting.current = false;
    },
    [],
  );

  async function connect() {
    const mine = ++turn.current;
    setBusy(true);
    setError(null);
    setConnected(null);
    setUpload(null);
    setCopied(false);
    let done: DesktopGithubConnected | null = null;
    try {
      const next = await startGithubConnect();
      if (mine !== turn.current) return;
      setCode(next);
      waiting.current = true;
      window.open(next.verificationUri, "_blank", "noopener");
      done = await finishGithubConnect(repoName.trim() || null);
      if (mine !== turn.current) return;
      setConnected(done);
      onConnected?.(done);
    } catch (err) {
      if (mine === turn.current) setError(formatError(err));
    } finally {
      if (mine === turn.current) {
        waiting.current = false;
        setBusy(false);
        setCode(null);
      }
    }
    if (done && mine === turn.current && githubConnectUploads()) await send(mine);
  }

  /** The first upload; Retry runs it again. */
  async function send(mine = ++turn.current) {
    setUpload("uploading");
    setError(null);
    try {
      await uploadWorkspace();
      if (mine === turn.current) setUpload("synced");
    } catch (err) {
      if (mine !== turn.current) return;
      setUpload("failed");
      setError(formatError(err));
    }
  }

  function cancel() {
    turn.current += 1;
    waiting.current = false;
    setBusy(false);
    setCode(null);
    void cancelGithubConnect().catch(() => undefined);
  }

  return (
    <div className="github-connect">
      {code && (
        <div className="github-connect-wait">
          <p className="muted">Enter this code on the GitHub page that opened:</p>
          <div className="github-code-row">
            <code className="github-code">{code.userCode}</code>
            <Button
              size="sm"
              onClick={() =>
                void navigator.clipboard
                  .writeText(code.userCode)
                  .then(() => setCopied(true))
                  .catch(() => undefined)
              }
            >
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
          <p className="muted github-connect-waiting" role="status" aria-live="polite">
            <span className="github-spinner" aria-hidden="true" /> Waiting for GitHub…{" "}
            <Button variant="link" onClick={() => window.open(code.verificationUri, "_blank", "noopener")}>
              Open the page again
            </Button>
          </p>
          <div className="screen-actions screen-actions--start">
            <Button variant="ghost" onClick={cancel}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {installUrl && (
        <p className="muted" role="status">
          WeaveForge needs its GitHub app on your repositories.{" "}
          <a href={installUrl} target="_blank" rel="noopener noreferrer">
            Install the app
          </a>
        </p>
      )}
      {!code && needsReconnect && !connected && (
        <p className="github-connect-reauth" role="alert">
          GitHub needs you to sign in again. Your repository stays the same.
        </p>
      )}
      {!code && !connected && (
        <label className="field">
          <span>Repository name</span>
          <input
            name="github-repo"
            value={repoName}
            onChange={(e) => setRepoName(e.target.value)}
            placeholder={needsReconnect ? "Leave empty to keep your repository" : "<your GitHub name>-weaveforge"}
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
          />
        </label>
      )}
      {!code && (
        <div className="screen-actions screen-actions--start">
          <Button variant="primary" disabled={busy || upload === "uploading"} onClick={() => void connect()}>
            {busy ? "Asking GitHub…" : needsReconnect && !connected ? "Reconnect" : "Connect GitHub"}
          </Button>
          {extra}
        </div>
      )}
      {connected && (
        <p className="muted" role="status">
          Connected to <strong>{connected.repo}</strong>.
          {connected.created ? " The private repository was made for you." : " The existing private repository is used."}
        </p>
      )}
      <div role="status" aria-live="polite">
        {upload === "uploading" && (
          <p className="muted github-connect-waiting">
            <span className="github-spinner" aria-hidden="true" /> Uploading your workspace…
          </p>
        )}
        {upload === "synced" && <p className="muted">Synced.</p>}
      </div>
      {error && <FormError>{error}</FormError>}
      {upload === "failed" && (
        <div className="screen-actions screen-actions--start">
          <Button variant="secondary" onClick={() => void send()}>
            Retry
          </Button>
        </div>
      )}
    </div>
  );
}
