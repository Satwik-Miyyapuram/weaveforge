"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { Button } from "@/components/button";
import { logToApp } from "@/lib/error-report/app-log";
import { formatError } from "@/lib/format-error";
import { readStored, writeStored } from "@/lib/safe-storage";
import { usePersistedState } from "@/lib/hooks/parts";
import {
  folderRemoteSync,
  githubConnectAvailable,
  inBrowser,
  onGithubReauth,
} from "@/features/workspace/application/parts-2";
import { onFolderConnected } from "@/features/workspace/application/workspace-folder";
import { GithubConnect } from "./github-connect";
import { isSnoozed, snoozeUntil } from "./github-onboarding-snooze";
import { SKIP_COPY } from "../application/github-onboarding-copy";
import { WebGithubGate, gateSkipsRoute } from "./web-github-gate";

/** Set once the card is answered: "skipped" or "connected". */
export const GITHUB_ONBOARDING_KEY = "weaveforge.githubOnboarding";
/** When "Later" was pressed on the reauth card; the card stays away until then. */
const SNOOZE_KEY = `${GITHUB_ONBOARDING_KEY}.snoozeUntil`;

/**
 * GitHub sync is on by default: once a workspace folder is chosen and has no
 * remote yet, this card offers it, with Connect GitHub first. Skip keeps
 * server sync and the card never comes back; Settings → Workspace folder
 * still has the button. When GitHub refuses the stored token, at start or
 * on any later sync, the card comes back, even after Skip, to ask for a new
 * sign-in. Paints nothing on an older shell. A browser has no folder, so its
 * files live in GitHub: it gets `WebGithubGate` instead, with no Skip.
 */
export function GithubOnboarding() {
  const skip = gateSkipsRoute(usePathname());
  if (!inBrowser()) return <DesktopGithubOnboarding />;
  return skip ? null : <WebGithubGate />;
}

function DesktopGithubOnboarding() {
  const [show, setShow] = useState(false);
  const [reauth, setReauth] = useState(false);
  const [done, setDone] = useState(false);
  const [snoozedUntil, setSnoozedUntil] = usePersistedState<number>(SNOOZE_KEY, 0);
  const [now, setNow] = useState(0);

  useEffect(() => {
    setNow(Date.now());
  }, [show, reauth, snoozedUntil]);

  useEffect(() => {
    if (!githubConnectAvailable()) return;
    let live = true;
    let seq = 0;
    const ask = () => {
      setReauth(true);
      setDone(false);
      setShow(true);
    };
    // Run at start and again each time a workspace folder connects, so a
    // folder chosen after mount is checked for a remote too.
    const check = () => {
      const mine = (seq += 1);
      const answered = readStored(GITHUB_ONBOARDING_KEY);
      // Rejects when no folder is chosen yet: nothing to sync, so no card.
      void folderRemoteSync("settings")
        .then((reply) => {
          if (!live || mine !== seq) return;
          if (reply.needsReconnect) ask();
          else if (!answered && !reply.url) setShow(true);
        })
        .catch((err) => {
          const msg = formatError(err);
          if (/no folder|not chosen|no workspace/i.test(msg)) return;
          logToApp({ level: "warn", source: "github-onboarding", message: msg });
        });
    };
    check();
    const offConnected = onFolderConnected(check);
    const stop = onGithubReauth(() => {
      if (live) ask();
    });
    return () => {
      live = false;
      offConnected();
      stop();
    };
  }, []);

  if (!show) return null;
  if (reauth && now > 0 && isSnoozed(now, snoozedUntil)) return null;

  const close = (answer: "skipped" | "connected") => {
    writeStored(GITHUB_ONBOARDING_KEY, answer);
    setShow(false);
  };

  if (reauth) {
    return (
      <aside className="release-notice-banner github-onboarding" aria-label="Sign in to GitHub again">
        <strong>Sync with GitHub paused</strong>
        <GithubConnect
          needsReconnect
          onConnected={() => setDone(true)}
          extra={
            <Button
              variant="ghost"
              title="Ask again in 24 hours"
              onClick={() => {
                setSnoozedUntil(snoozeUntil(Date.now()));
                setShow(false);
              }}
            >
              Later
            </Button>
          }
        />
        {done && (
          <Button variant="secondary" onClick={() => close("connected")}>
            Done
          </Button>
        )}
      </aside>
    );
  }

  return (
    <aside className="release-notice-banner github-onboarding" aria-label="Sync with GitHub">
      <strong>Sync with GitHub</strong>
      <p className="release-notice-body">
        Your notes sync to your own private GitHub repository. GitHub holds your synced files; the WeaveForge
        server only relays live shared sessions.
      </p>
      <ul className="github-onboarding-points">
        <li>You own the data and its full history.</li>
        <li>Works when our server is down.</li>
        <li>Needs a GitHub account.</li>
        <li>GitHub can read what is in your private repository.</li>
        <li>Syncs every few seconds, not instantly.</li>
      </ul>
      <GithubConnect
        onConnected={() => {
          writeStored(GITHUB_ONBOARDING_KEY, "connected");
          setDone(true);
        }}
        extra={
          <Button variant="ghost" title="Keep syncing through the WeaveForge server" onClick={() => close("skipped")}>
            Skip
          </Button>
        }
      />
      <p className="release-notice-body">{SKIP_COPY}</p>
      {done && (
        <Button variant="secondary" onClick={() => close("connected")}>
          Done
        </Button>
      )}
    </aside>
  );
}
