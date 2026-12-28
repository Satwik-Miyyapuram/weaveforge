"use client";

import { useEffect, useMemo, useState } from "react";
import { relayUrl } from "@/lib/parts";
import { useCopyFeedback } from "@/lib/hooks/use-copy-feedback";

import { getContainer } from "@/bootstrap";
import { reportRepo } from "@/lib/error-report/parts";
import { recentLogs } from "@/lib/error-report/log-buffer";
import { desktop } from "@/lib/desktop/desktop-bridge";
import { coreIfReady, loadCore, readyCore } from "@/lib/rust-core";
import { Button } from "@/components/button";

/** Where the error was shown, read off the page when "Report" was pressed. */
export interface ReportContext {
  /** Screen and section, e.g. "Experiments › Metrics". */
  where?: string;
  /** When it was shown, ISO 8601. */
  at?: string;
}

/**
 * "This broke, and I want you to know about it."
 *
 * The error screens tell a reader what happened and what to try; they never gave
 * them a way to say it happened. This is that way: a report the app files for
 * them, in the issue tracker the owner actually reads.
 *
 * It is laid out as the report it produces, top to bottom, because a bug report
 * is only as useful as its steps to reproduce, and the first version of this
 * asked for "anything else? (optional)" and got nothing:
 *
 *   * **The error, as shown.** Quoted back first, so the reader knows which
 *     problem they are reporting.
 *   * **A title and the steps.** The title is prefilled from the error and
 *     editable. The steps are the one thing only the reader knows, so they are
 *     asked for by name, with an example of the shape that helps.
 *   * **What is attached without asking, listed.** Screen and section, route,
 *     version, platform, time, and a count of recent errors, with the full text
 *     one click away rather than behind a second disclosure inside the first.
 *     The logs are errors and warnings only — never `console.log`, which in this
 *     app prints note titles — redacted here so the preview is the truth, then
 *     again on the server, which is the copy that decides.
 *   * **No account identity is attached.** The issue says what broke, not who hit
 *     it.
 *   * **Failure is legible, and there is always a way to send it.** A copy with
 *     no report endpoint (the desktop app, or a deployment without a GitHub
 *     token) opens GitHub's own new-issue form with the same report filled in,
 *     where the reader submits it as themselves; "Copy report" works anywhere.
 */
export function ErrorReportPanel(props: ErrorReportProps) {
  // Error screens can show before the Rust core has loaded, or because it
  // failed to. The report is redacted by the core, so it waits for it.
  const [core, setCore] = useState(coreIfReady);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (core) return;
    let live = true;
    loadCore().then(
      (loadedCore) => live && setCore(loadedCore),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [core]);
  if (core) return <ReportForm {...props} />;
  return (
    <p className="report-sent" role="status">
      {failed ? "The report form could not load. Copy the technical details instead." : "Loading the report form…"}
    </p>
  );
}

interface ErrorReportProps {
  /** A one-line summary, prefilled from the error and editable. */
  title: string;
  /** The technical detail: message, stack, whatever the boundary captured. */
  detail: string;
  /** Where in the app this happened. */
  route?: string;
  /**
   * Already the thing the reader asked for (opened from a "Report" button), so
   * shown in full. Without it the crash screens show it behind one disclosure,
   * under the explanation that is their main content.
   */
  open?: boolean;
  context?: ReportContext;
}

function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function ReportForm({ title, detail, route, open, context }: ErrorReportProps) {
  const [summary, setSummary] = useState(title);
  const [steps, setSteps] = useState("");
  const [showAttached, setShowAttached] = useState(false);
  const { copiedKey, copy: copyWithFeedback } = useCopyFeedback(2000);
  const copied = copiedKey === "report";
  const [state, setState] = useState<
    { status: "idle" } | { status: "sending" } | { status: "sent"; url: string | null } | { status: "failed"; message: string; fallback: boolean }
  >({ status: "idle" });

  const logs = useMemo(() => readyCore().redactAndCap(recentLogs()).text, []);
  const logCount = logs ? logs.split("\n").filter((line) => line.trim()).length : 0;
  const shown = readyCore().redactAndCap(detail).text;
  const where = route ?? (typeof location === "undefined" ? "" : `${location.pathname}${location.search}`);
  const version = process.env.NEXT_PUBLIC_APP_VERSION ?? "";
  // No server in the desktop app, so no endpoint: go straight to GitHub's form.
  const bridge = desktop();
  const noEndpoint = bridge !== null;
  const platform = bridge
    ? `Desktop app (${bridge.platform === "win32" ? "Windows" : bridge.platform === "darwin" ? "macOS" : "Linux"})`
    : typeof navigator === "undefined"
      ? ""
      : `Browser (${navigator.userAgent.match(/(Firefox|Edg|Chrome|Safari)\/[\d.]+/)?.[0] ?? "unknown"})`;
  const at = context?.at ?? new Date().toISOString();

  const attached: [string, string][] = [
    ["Screen", context?.where ?? ""],
    ["Route", where],
    ["Version", version],
    ["Platform", platform],
    ["Time", at.replace("T", " ").replace(/\.\d+Z$/, " UTC")],
  ];
  const cleanSteps = readyCore().redactAndCap(steps).text;
  const markdown = (withHeading = true) =>
    readyCore().reportMarkdown({
      withHeading,
      detail: shown,
      steps: cleanSteps,
      route: where,
      version,
      logs,
      context: attached.filter(([label]) => label !== "Route" && label !== "Version"),
    });
  const githubUrl = () => readyCore().newIssueUrl(summary, markdown(), reportRepo());

  const copy = () => copyWithFeedback("report", `# ${summary}\n\n${markdown()}`);

  const send = async () => {
    setState({ status: "sending" });
    try {
      const token = await getContainer().auth.auth.getAccessToken();
      const response = await fetch(relayUrl("/api/report-issue"), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          title: summary,
          // The route files `detail` under its own "What happened" heading;
          // the steps and the context ride in it, so the server's layout
          // needs no new fields.
          detail: markdown(false),
          logs,
          route: where,
          appVersion: version,
        }),
      });

      const body = (await response.json().catch(() => ({}))) as { url?: string | null; error?: string };
      if (response.ok) {
        setState({ status: "sent", url: body.url ?? null });
        return;
      }
      setState({
        status: "failed",
        message:
          response.status === 401
            ? "Sign in again, then retry — a report needs an account so the tracker cannot be filled by strangers."
            : response.status === 404 || response.status === 405 || response.status === 503
              ? // No endpoint, or no token behind it: GitHub's own form still works.
                "This copy of the app cannot file reports itself. Open it on GitHub to send it from your account."
              : (body.error ?? "The report could not be filed."),
        fallback: response.status !== 401,
      });
    } catch {
      // Offline, most likely: the error screen is often the first thing a reader
      // sees when the network is already the problem.
      setState({ status: "failed", message: "No connection. The report was not sent.", fallback: false });
    }
  };

  if (state.status === "sent") {
    const issueUrl = safeHttpUrl(state.url);
    return (
      <p className="report-sent">
        Reported — thank you.{" "}
        {issueUrl ? (
          <a href={issueUrl} target="_blank" rel="noreferrer">
            Follow it on GitHub
          </a>
        ) : (
          "It is in the issue tracker."
        )}
      </p>
    );
  }

  const body = (
    <div className="report-panel">
      <figure className="report-shown">
        <figcaption>The error you saw</figcaption>
        <blockquote>{shown || "(no message)"}</blockquote>
      </figure>

      <label className="report-field">
        <span>Title</span>
        <input value={summary} onChange={(event) => setSummary(event.target.value)} maxLength={200} />
      </label>

      <label className="report-field">
        <span>
          What were you doing? <em>Steps to make it happen again</em>
        </span>
        <textarea
          value={steps}
          onChange={(event) => setSteps(event.target.value)}
          rows={4}
          placeholder={"1. Opened the experiment “baseline-lr3e4”\n2. Scrolled to Metrics\n3. The error appeared instead of the chart"}
        />
      </label>

      <section className="report-attached" aria-label="Attached automatically">
        <div className="report-attached-head">
          <span>Attached automatically</span>
          <Button variant="link" onClick={() => setShowAttached((v) => !v)}>
            {showAttached ? "Hide full text" : "Show full text"}
          </Button>
        </div>
        <dl>
          {attached
            .filter(([, value]) => value)
            .map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          <div>
            <dt>Recent errors</dt>
            <dd>{logCount === 0 ? "none logged" : `${logCount} line${logCount === 1 ? "" : "s"} from this session`}</dd>
          </div>
        </dl>
        {showAttached ? <pre className="report-preview">{markdown()}</pre> : null}
        <p className="report-privacy">Nothing about your account is included, and nothing is sent until you press the button below.</p>
      </section>

      <div className="report-actions">
        {noEndpoint ? (
          <Button variant="primary" href={githubUrl()} target="_blank" rel="noreferrer">
            Open on GitHub to send
          </Button>
        ) : (
          <Button variant="primary" onClick={() => void send()} disabled={state.status === "sending"}>
            {state.status === "sending" ? "Sending…" : "Send report"}
          </Button>
        )}
        <Button onClick={() => void copy()}>
          {copied ? "Copied" : "Copy report"}
        </Button>
        {noEndpoint ? <span className="report-hint">Opens GitHub with this filled in; you submit it there.</span> : null}
      </div>
      {state.status === "failed" ? (
        <p className="report-failed" role="alert">
          {state.message}{" "}
          {state.fallback ? (
            <a href={githubUrl()} target="_blank" rel="noreferrer">
              Open on GitHub
            </a>
          ) : null}
        </p>
      ) : null}
    </div>
  );

  if (open) return body;
  return (
    <details className="report-disclosure">
      <summary>Report this problem</summary>
      {body}
    </details>
  );
}
