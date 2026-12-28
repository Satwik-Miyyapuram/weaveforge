"use client";

import { useEffect, useState } from "react";
import { getLightContainer } from "@/light-bootstrap";
import { FormError } from "@/components/form-error";
import { WeaveForgeLogo } from "@/components/weave-forge-logo";
import { appOrigin, authRedirectTo, pastedSignInQuery } from "@/lib/desktop/desktop-auth";
import { desktop } from "@/lib/desktop/desktop-bridge";
import { enterNoAccountOnDesktop } from "@/backend/providers/files/enter-no-account";
import { runBusy } from "./run-busy";
import { rememberSignInReturn } from "./sign-in-return";
import { Button } from "@/components/button";

/**
 * Sign in: password, Google, an emailed code or link, or (desktop only) no
 * account at all. On success the AuthProvider flips to signed-in.
 * `offerNoAccount` is off where the window already has a workspace, such as
 * the session-expired overlay: there, signing in again is the only answer.
 */
export function LoginScreen({ offerNoAccount = true }: { offerNoAccount?: boolean } = {}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [isSignUp, setIsSignUp] = useState(false);
  const [sent, setSent] = useState(false);
  const [magicLinkSent, setMagicLinkSent] = useState(false);
  const [resetSent, setResetSent] = useState(false);
  const [otpSent, setOtpSent] = useState(false);
  const [otp, setOtp] = useState("");
  const [busy, setBusy] = useState(false);
  // The local-only entry is picking or opening a folder, not signing in.
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only the desktop app can open a workspace folder without a session, so a
  // browser never sees the offer. Read after mount: the first render is the server's.
  const [onThisComputer, setOnThisComputer] = useState(false);
  useEffect(() => {
    setOnThisComputer(desktop() !== null);
  }, []);
  // The shell's folder warnings, shown before the reload; Continue goes on.
  const [folderWarnings, setFolderWarnings] = useState<{ text: string; ok: () => void } | null>(null);
  // When another program holds the sign-in port, the browser's redirect never
  // reaches this window, so the reader pastes the address it was sent to.
  const [portTaken, setPortTaken] = useState(false);
  const [pasted, setPasted] = useState("");
  useEffect(() => {
    let active = true;
    void desktop()?.signInListening?.().then((listening) => {
      if (active) setPortTaken(!listening);
    });
    return () => {
      active = false;
    };
  }, []);

  // The origin in a browser, and the desktop return page in the app — see
  // `lib/desktop-auth.ts` for why those differ.
  const redirectTo = authRedirectTo;

  // Every action below: busy while it runs, its failure shown, the button freed.
  const run = (action: () => Promise<void>) => runBusy(setBusy, setError, action);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    return run(async () => {
      if (isSignUp) {
        await getLightContainer().auth.signUpWithPassword(email.trim(), password);
        setSent(true);
      } else {
        await getLightContainer().auth.signInWithPassword(email.trim(), password);
      }
    });
  }

  /** A browser comes back from Google or the emailed link on home: keep this page to return to. */
  function keepPage() {
    try {
      if (desktop() === null) rememberSignInReturn(window.localStorage, window.location);
    } catch {
      // Blocked storage only means sign-in lands on home.
    }
  }

  function google() {
    // Either the browser leaves for Google, or (Android) the account picker
    // signs in here or is closed; both of those leave the screen usable.
    keepPage();
    return run(() => getLightContainer().auth.signInWithGoogle(redirectTo()));
  }

  function sendMagicLink() {
    return run(async () => {
      keepPage();
      await getLightContainer().auth.sendMagicLink(email.trim(), redirectTo());
      setMagicLinkSent(true);
    });
  }

  function sendPasswordReset() {
    return run(async () => {
      // A path is appended here, so this one wants the plain origin rather
      // than wherever a provider sign-in is told to come back to.
      const origin = appOrigin();
      if (!origin) throw new Error("Password reset is only available in a browser.");
      await getLightContainer().auth.sendPasswordReset(email.trim(), `${origin}/reset-password`);
      setResetSent(true);
    });
  }

  function sendOtp() {
    return run(async () => {
      await getLightContainer().auth.sendEmailOtp(email.trim());
      setOtpSent(true);
    });
  }

  function finishPasted(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    return run(async () => {
      const query = pastedSignInQuery(pasted);
      if (!query) throw new Error("That is not the sign-in address. Copy the whole address from the browser tab the sign-in ended on.");
      await getLightContainer().auth.completeOAuth(query);
    });
  }

  function verifyOtp(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    return run(() => getLightContainer().auth.verifyEmailOtp(email.trim(), otp.trim()));
  }

  const switchMode = () => {
    setIsSignUp(!isSignUp);
    setError(null);
  };

  return (
    <section className="auth-screen auth-split">
      <AuthArt />
      <div className="auth-panel">
        <div className="auth-card">
          {sent ? (
            <>
              <h2 className="auth-title">Check your email</h2>
              <p className="auth-sub">
                We sent a confirmation link to <strong>{email}</strong>. Open it to activate your account.
              </p>
              <Button variant="primary"
                onClick={() => {
                  setSent(false);
                  setIsSignUp(false);
                  setPassword("");
                  setError(null);
                }}
              >
                Back to sign in
              </Button>
            </>
          ) : magicLinkSent ? (
            <>
              <h2 className="auth-title">Check your email</h2>
              <p className="auth-sub">We sent a sign-in link to <strong>{email}</strong>. Open it to sign in.</p>
              <Button variant="ghost" onClick={() => setMagicLinkSent(false)}>Back</Button>
            </>
          ) : resetSent ? (
            <>
              <h2 className="auth-title">Password reset sent</h2>
              <p className="auth-sub">If an account exists for <strong>{email}</strong>, you&rsquo;ll get a link to choose a new password.</p>
              <Button variant="ghost" onClick={() => setResetSent(false)}>Back</Button>
            </>
          ) : otpSent ? (
            <>
              <h2 className="auth-title">Enter your code</h2>
              <p className="auth-sub">We sent a short-lived code to <strong>{email}</strong>.</p>
              <form className="auth-email" onSubmit={(event) => void verifyOtp(event)}>
                <div className="field">
                  <label htmlFor="email-otp">Email code</label>
                  <input id="email-otp" value={otp} onChange={(event) => setOtp(event.target.value)} inputMode="numeric" autoComplete="one-time-code" required />
                </div>
                {error && <FormError>{error}</FormError>}
                <Button type="submit" variant="primary" disabled={busy}>{busy ? "Verifying…" : "Verify code"}</Button>
              </form>
              <Button variant="ghost" onClick={() => { setOtpSent(false); setOtp(""); }} disabled={busy}>Back</Button>
            </>
          ) : (
            <>
              <h2 className="auth-title">{isSignUp ? "Create an account" : "Sign in"}</h2>
              <p className="auth-sub">
                {isSignUp ? "Already have an account? " : "Use your lab email. New here? "}
                <Button variant="link" onClick={switchMode} disabled={busy}>
                  {isSignUp ? "Sign in" : "Create an account"}
                </Button>
              </p>

              <form className="auth-email" onSubmit={submit}>
                <div className="field">
                  <label htmlFor="email">Email</label>
                  <input
                    id="email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@university.edu"
                    autoComplete="email"
                    required
                  />
                </div>
                <div className="field">
                  <div className="auth-label-row">
                    <label htmlFor="password">Password</label>
                    {!isSignUp && (
                      <Button
                        variant="link"
                        size="sm"
                        disabled={busy}
                        onClick={() => {
                          if (!email.trim()) {
                            setError("Enter your email address above first to reset your password.");
                            return;
                          }
                          void sendPasswordReset();
                        }}
                      >
                        Forgot password?
                      </Button>
                    )}
                  </div>
                  <input
                    id="password"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    autoComplete={isSignUp ? "new-password" : "current-password"}
                    required
                  />
                </div>
                {error && <FormError>{error}</FormError>}
                <Button type="submit" variant="primary" disabled={busy}>
                  {busy && !opening ? (isSignUp ? "Creating account…" : "Signing in…") : (isSignUp ? "Create account" : "Sign in")}
                </Button>
              </form>

              <div className="auth-divider"><span>or</span></div>

              <div className="auth-alt">
                <Button onClick={google} disabled={busy}>
                  <GoogleMark />
                  Continue with Google
                </Button>
                {!isSignUp && (
                  <>
                    <Button onClick={() => void sendOtp()} disabled={busy || !email.trim()}>
                      Email me a sign-in code
                    </Button>
                    <Button variant="link" size="sm" onClick={() => void sendMagicLink()} disabled={busy || !email.trim()}>
                      Email me a sign-in link instead
                    </Button>
                  </>
                )}
              </div>

              {portTaken && (
                <form className="auth-email" onSubmit={(event) => void finishPasted(event)}>
                  <p className="auth-sub">
                    Another program is using the port sign-in returns to, so the browser cannot hand the sign-in back.
                    After signing in there, copy the address from the browser tab and paste it here.
                  </p>
                  <div className="field">
                    <label htmlFor="pasted-sign-in">Sign-in address</label>
                    <input id="pasted-sign-in" value={pasted} onChange={(event) => setPasted(event.target.value)} placeholder="http://127.0.0.1:53682/auth/callback?code=…" autoComplete="off" required />
                  </div>
                  <Button type="submit" disabled={busy || !pasted.trim()}>Finish sign-in</Button>
                </form>
              )}

              {offerNoAccount && onThisComputer && (
                <Button variant="link"
                  disabled={busy}
                  onClick={() => void run(async () => {
                    // Picks the folder only; the reloaded window connects it.
                    await enterNoAccountOnDesktop({
                      showWarnings: (warnings) => new Promise<void>((resolve) => {
                        setFolderWarnings({ text: warnings.join(" "), ok: resolve });
                      }),
                    });
                  })}
                >
                  Use without an account
                </Button>
              )}

              {folderWarnings && (
                <div className="auth-email" role="alert">
                  <p className="auth-sub">{folderWarnings.text}</p>
                  <Button variant="primary" onClick={() => { folderWarnings.ok(); setFolderWarnings(null); }}>
                    Continue
                  </Button>
                </div>
              )}

              <p className="auth-fine">By signing in you agree to the privacy notice shown next.</p>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

/**
 * The left half: the product in one line and three cards in its own look, so
 * the first screen already reads like the app. Decorative past the headline.
 */
function AuthArt() {
  return (
    <aside className="auth-art">
      <div className="auth-art-brand">
        <WeaveForgeLogo />
        <strong>WeaveForge</strong>
      </div>
      <div className="auth-art-copy">
        <h1 className="auth-art-title">Research,<br />unified.</h1>
        <p className="auth-art-lede">
          Papers, notes and experiments, woven into one space.
        </p>
      </div>
      <div className="auth-art-cards" aria-hidden="true">
        <div className="auth-art-card auth-art-card--reading">
          <span className="auth-art-chip">Reading</span>
          <strong>Locating and editing factual associations in GPT</strong>
          <span className="auth-art-meta">Meng et al. · 2022</span>
        </div>
        <div className="auth-art-card auth-art-card--running">
          <span className="auth-art-chip">Running</span>
          <strong>EXP-07 ROME layer sweep</strong>
          <span className="auth-art-meta">epoch 6 of 10</span>
        </div>
        <div className="auth-art-card auth-art-card--draft">
          <span className="auth-art-chip">Draft</span>
          <strong>Chapter 3 outline</strong>
          <span className="auth-art-meta">612 words · 2 backlinks</span>
        </div>
      </div>
      <p className="auth-art-foot">Private by default · works offline</p>
    </aside>
  );
}

function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.4 29.3 35 24 35c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34.6 5.1 29.6 3 24 3 12.4 3 3 12.4 3 24s9.4 21 21 21 21-9.4 21-21c0-1.2-.1-2.3-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 16 19 13 24 13c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34.6 6.1 29.6 4 24 4 16 4 9.1 8.6 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.3 0-9.7-2.6-11.3-7l-6.5 5C9.1 39.3 16 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.1-4.1 5.6l6.2 5.2C41.1 35.4 45 30.3 45 24c0-1.2-.1-2.3-.4-3.5z" />
    </svg>
  );
}
