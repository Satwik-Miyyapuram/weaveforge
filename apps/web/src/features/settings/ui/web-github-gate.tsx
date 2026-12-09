"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/button";
import { FormError } from "@/components/form-error";
import { Modal } from "@/components/modal";
import { formatError } from "@/lib/format-error";
import { onWebGithubChange, webGithubRepo, webGithubSignedIn } from "@/features/workspace/application/web-github";
import { webSync } from "@/features/workspace/application/web-sync";
import { GithubConnect } from "./github-connect";

type Phase = "connect" | "copying" | "failed" | "open";

const connected = () => webGithubRepo() !== null && webGithubSignedIn();

/**
 * A share link and the shared items it opens live on the relay, not in the
 * user's repo, so someone without GitHub can still open what was shared.
 */
export function gateSkipsRoute(pathname: string | null): boolean {
  return pathname === "/link" || pathname === "/shared" || pathname === "/shared/";
}

/**
 * In a browser the files live in the user's GitHub repo, so the app stays
 * behind this until GitHub is connected and the repo is copied in. There is
 * no Skip. The token is kept in memory only; with the GitHub App's kept
 * refresh token a reload stays signed in, and without it, or once GitHub
 * refuses both, the gate comes back to sign in again.
 */
export function WebGithubGate({ sync = () => webSync().sync() }: { sync?: () => Promise<unknown> }) {
  const [phase, setPhase] = useState<Phase>(() => (connected() ? "open" : "connect"));
  const [error, setError] = useState<string | null>(null);

  useEffect(
    () =>
      onWebGithubChange(() => {
        if (!connected()) setPhase("connect");
      }),
    [],
  );

  async function copy() {
    setPhase("copying");
    setError(null);
    try {
      await sync();
      setPhase("open");
    } catch (err) {
      setError(formatError(err));
      setPhase(connected() ? "failed" : "connect");
    }
  }

  if (phase === "open") return null;
  const repo = webGithubRepo();

  return (
    <Modal title="Connect GitHub" dismissible={false} className="github-onboarding">
      {phase === "copying" && <p className="release-notice-body">Copying your files from GitHub…</p>}
      {phase === "failed" && (
        <>
          <FormError>{error}</FormError>
          <Button onClick={() => void copy()}>Retry</Button>
        </>
      )}
      {phase === "connect" && (
        <>
          <p className="release-notice-body">
            {repo
              ? `Sign in to GitHub again to open your files in ${repo.repo}.`
              : "In the browser your notes live in your own private GitHub repository, so WeaveForge needs GitHub to open them."}
          </p>
          {error && <FormError>{error}</FormError>}
          <ul className="github-onboarding-points">
            <li>You own the data and its full history.</li>
            <li>GitHub can read what is in your private repository.</li>
            <li>Syncs every few seconds, not instantly.</li>
          </ul>
          <GithubConnect onConnected={() => void copy()} />
        </>
      )}
    </Modal>
  );
}
