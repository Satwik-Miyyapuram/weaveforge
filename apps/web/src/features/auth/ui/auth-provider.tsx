"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { AuthUser } from "../domain/parts";
import { nextAuthStep } from "../domain/parts";
import { clearSessionCaches } from "@/lib/cache/parts";
import { desktop } from "@/lib/desktop/desktop-bridge";
import { leaveAfterFlush } from "@/lib/desktop/close-flush";
import { invalidateAllRepoCaches } from "@/lib/cache/parts-1";
import { clearAllScreenCaches } from "@/lib/cache/parts-2";
import { setSessionLost } from "@/lib/parts";
import { loadCore } from "@/lib/rust-core";
import { logToApp } from "@/lib/error-report/app-log";
import { stopAllRelays } from "@/features/ai-assistant/infrastructure/mcp-relay-manager";
import { completeDesktopSignIn } from "./complete-desktop-sign-in";

interface AuthState {
  user: AuthUser | null;
  loading: boolean;
  /**
   * The session lapsed without anyone signing out. `user` is still the last
   * signed-in user so the app, and the workspace folder it mirrors, stay put;
   * the shell asks for a fresh sign-in instead of dropping to the login screen.
   */
  expired: boolean;
  /**
   * Bumped when a lapsed session comes back. Screens that loaded while signed
   * out hold the server's refusals; the shell keys on this so they load again.
   */
  sessionEpoch: number;
  signOut: () => Promise<void>;
  updatePassword: (password: string) => Promise<void>;
}

/** @internal exported for tests, which provide a user without signing in. */
export const AuthContext = createContext<AuthState | null>(null);

/**
 * Provides auth state to the tree. Reads the current user once on mount and
 * subscribes to changes. All access to the auth service goes through the
 * container (composition root) — never supabase-js directly.
 */
export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [expired, setExpired] = useState(false);
  const [sessionEpoch, setSessionEpoch] = useState(0);
  const wasExpired = useRef(false);
  const lastUser = useRef<AuthUser | null>(null);
  const signingOut = useRef(false);

  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | undefined;
    // Leaving the page cancels its fetches (the core's .wasm too): that is no failed start.
    let leaving = false;
    const onLeave = () => {
      leaving = true;
    };
    const onShow = () => {
      leaving = false;
    };
    window.addEventListener("pagehide", onLeave);
    window.addEventListener("pageshow", onShow);

    // nextAuthStep runs in the Rust core, so auth starts once the core is loaded.
    void Promise.all([import("@/light-bootstrap"), loadCore()]).then(([{ getLightContainer }]) => {
      if (!active) return;
      const auth = getLightContainer().auth;
      // Resolve auth from the locally-stored session (no network): onChange
      // fires INITIAL_SESSION immediately with the persisted session, so cold
      // reopens paint instantly. Supabase auto-refreshes tokens in the
      // background and re-fires onChange; server-side RLS validates every data
      // request, so we don't block the UI on a getUser() round-trip (which also
      // used to sign users out when offline).
      unsubscribe = auth.onChange((u) => {
        if (!active) return;
        setLoading(false);
        const step = nextAuthStep({
          user: u,
          previous: lastUser.current,
          signingOut: signingOut.current,
          wasExpired: wasExpired.current,
          desktop: Boolean(desktop()),
          // 0.9.8 keeps no local-copy marker: there is no other account's copy to find.
          localAccount: () => null,
        });
        switch (step.kind) {
          case "offline":
            lastUser.current = step.user;
            wasExpired.current = true;
            setSessionLost(true);
            setExpired(true);
            setUser(step.user);
            return;
          case "expired":
            wasExpired.current = true;
            setSessionLost(true);
            setExpired(true);
            return;
          case "signedOut":
            wasExpired.current = false;
            setSessionLost(false);
            signingOut.current = false;
            lastUser.current = null;
            setExpired(false);
            stopAllRelays();
            clearSessionCaches();
            setUser(null);
            return;
          case "otherAccountOnDisk":
            stopAllRelays();
            clearSessionCaches();
            void leaveAfterFlush(() => window.location.reload());
            return;
          case "signedIn":
            if (step.clearCaches) clearSessionCaches();
            else if (step.refetch) {
              invalidateAllRepoCaches();
              clearAllScreenCaches();
              setSessionEpoch((n) => n + 1);
            }
            wasExpired.current = false;
            setSessionLost(false);
            lastUser.current = step.user;
            setExpired(false);
            setUser(step.user);
        }
      });
    }).catch((error: unknown) => {
      // A chunk that fails to load would otherwise leave the app on its
      // loading screen for good; show the signed-out state instead.
      if (leaving) return;
      console.error("[weaveforge] auth could not start:", error);
      logToApp({ level: "error", source: "auth", message: "auth could not start", detail: String(error) });
      if (active) setLoading(false);
    });

    return () => {
      active = false;
      unsubscribe?.();
      window.removeEventListener("pagehide", onLeave);
      window.removeEventListener("pageshow", onShow);
    };
  }, []);

  /**
   * Finishes a sign-in that came back to the desktop shell.
   *
   * The window never leaves the app's own origin during a provider sign-in —
   * the browser does that part — so nothing here reads a URL. The shell hands
   * over the callback's query string and this redeems it, which works because
   * the PKCE verifier was made in this renderer and has stayed in it.
   *
   * A browser has no bridge, so this subscribes to nothing and costs nothing.
   */
  useEffect(() => {
    const bridge = desktop();
    if (!bridge) return;
    let active = true;
    const stop = bridge.onSignIn((query) => {
      void completeDesktopSignIn(query, { isActive: () => active });
    });
    return () => {
      active = false;
      stop();
    };
  }, []);

  const signOut = useCallback(async () => {
    signingOut.current = true;
    wasExpired.current = false;
    setSessionLost(false);
    if (expired) {
      // The session is already gone, so the auth service has nothing to
      // announce; finish the sign-out here.
      lastUser.current = null;
      setExpired(false);
      setUser(null);
    }
    stopAllRelays();
    clearSessionCaches();
    try {
      const { getLightContainer } = await import("@/light-bootstrap");
      await getLightContainer().auth.signOut();
    } catch (error) {
      // No sign-out event will come to clear the flag, and a set flag makes
      // a later lapsed session look like a sign-out.
      signingOut.current = false;
      throw error;
    }
  }, [expired]);

  const updatePassword = useCallback(async (password: string) => {
    const { getLightContainer } = await import("@/light-bootstrap");
    await getLightContainer().auth.updatePassword(password);
  }, []);

  const value = useMemo(
    () => ({ user, loading, expired, sessionEpoch, signOut, updatePassword }),
    [user, loading, expired, sessionEpoch, signOut, updatePassword],
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within an AuthProvider.");
  return ctx;
}
