"use client";

import Link from "next/link";
import { useState } from "react";

import { NavIcon } from "@/app/nav-icon";
import { Button } from "@/components/button";
import { openOnboardingWizard } from "@/features/onboarding";
import type { DashboardStats } from "../application/parts";
import {
  buildOnboardingSteps,
  dismissOnboarding,
  isOnboardingDismissed,
  shouldShowOnboarding,
  type OnboardingStep,
} from "../application/onboarding";

/**
 * Dismissible first-run checklist on Home. Uses the same `.hg-card` / `.hg-tile`
 * primitives as ContinueCard so it inherits every theme (Light, Dark, CRT, Soft)
 * without bespoke styles.
 */
export function GettingStartedCard({
  stats,
  onQuickPaper,
  onQuickNote,
  onQuickLog,
}: {
  stats: DashboardStats;
  onQuickPaper: () => void;
  onQuickNote: () => void;
  onQuickLog: () => void;
}) {
  const [dismissed, setDismissed] = useState(() => isOnboardingDismissed());
  const isDocsDemo =
    typeof globalThis !== "undefined" &&
    (globalThis as { weaveforge?: { version?: string } }).weaveforge?.version === "docs-demo";
  if (!shouldShowOnboarding(dismissed, isDocsDemo)) return null;

  const steps = buildOnboardingSteps(stats);
  const handleDismiss = () => {
    dismissOnboarding();
    setDismissed(true);
  };

  const renderTile = (step: OnboardingStep) => {
    const chipState = step.done ? "done" : "active";
    const inner = (
      <>
        <NavIcon name={step.icon} />
        <span className="hg-tile-body">
          <span className="hg-tile-title">{step.title}</span>
          <span className="state-chip" data-state={chipState}>
            {step.chip}
          </span>
        </span>
      </>
    );

    const href =
      step.id === "paper"
        ? "/papers"
        : step.id === "note"
          ? "/workspace"
          : step.id === "log"
            ? "/experiments"
            : "/settings#settings-mods";

    if (step.id === "customize") {
      return (
        <Link key={step.id} href={href} className="hg-tile">
          {inner}
        </Link>
      );
    }

    const onClick =
      step.id === "paper"
        ? onQuickPaper
        : step.id === "note"
          ? onQuickNote
          : onQuickLog;

    return (
      <Link
        key={step.id}
        href={href}
        className="hg-tile"
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
          e.preventDefault();
          onClick();
        }}
      >
        {inner}
      </Link>
    );
  };

  return (
    <section className="card hg-card hg-continue" data-state="active" aria-label="Getting started">
      <div className="hg-head">
        <h2>Getting started</h2>
        <div style={{ display: "inline-flex", gap: 6 }}>
          <Button variant="ghost" size="sm" onClick={openOnboardingWizard}>
            Setup guide
          </Button>
          <Button variant="ghost" size="sm" onClick={handleDismiss}>
            Dismiss
          </Button>
        </div>
      </div>
      <div className="hg-tiles">{steps.map(renderTile)}</div>
    </section>
  );
}
