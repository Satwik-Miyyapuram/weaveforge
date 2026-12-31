"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";

import { getContainer } from "@/bootstrap";
import { Button } from "@/components/button";
import { FormError } from "@/components/form-error";
import { Modal } from "@/components/modal";
import { useProject } from "@/features/projects";
import { seedSampleProject } from "@/features/projects/application/seed-sample-project";
import { useSubmit } from "@/lib/hooks/parts";
import {
  CARD_TINT_OPTIONS,
  DARK_THEME_OPTIONS,
  LIGHT_THEME_OPTIONS,
  SURFACE_STYLE_OPTIONS,
  type CardTint,
  type SurfaceStyle,
  type ThemeMode,
} from "@/lib/theme/theme";
import { persistThemeChange, readLocalAppearance } from "@/lib/theme/theme-persistence";
import {
  isWizardDone,
  markWizardDone,
  OPEN_ONBOARDING_EVENT,
  shouldAutoOpenWizard,
  WIZARD_STEPS,
} from "../application/wizard-state";

/**
 * Interactive 4-step first-run onboarding wizard:
 * 1. Live theme, mode, surface & card tint customization
 * 2. Real project creation (or optional sample workspace loader)
 * 3. Optional 1-click links to Zotero, Obsidian plugins, and Local MCP
 * 4. Essential shortcuts & ready state
 */
export function OnboardingWizard() {
  const router = useRouter();
  const { projects, setProject, refresh } = useProject();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);

  // Live appearance state read from current device settings.
  const [mode, setMode] = useState<ThemeMode>("light");
  const [lightTheme, setLightTheme] = useState("brutal");
  const [darkTheme, setDarkTheme] = useState("brutal-dark");
  const [surfaces, setSurfaces] = useState<SurfaceStyle>("borderless");
  const [cardTint, setCardTint] = useState<CardTint>("bar");

  // Step 2 project creation state.
  const [projectName, setProjectName] = useState("");
  const [createdName, setCreatedName] = useState<string | null>(null);

  useEffect(() => {
    const syncAppearance = () => {
      const a = readLocalAppearance();
      setMode(a.mode === "dark" ? "dark" : "light");
      setLightTheme(a.lightTheme || "brutal");
      setDarkTheme(a.darkTheme || "brutal-dark");
      setSurfaces((a.surfaces as SurfaceStyle) || "borderless");
      setCardTint((a.cardTint as CardTint) || "bar");
    };
    syncAppearance();

    const isDocsDemo =
      (globalThis as { weaveforge?: { version?: string } }).weaveforge?.version === "docs-demo";
    const isWebDriver = typeof navigator !== "undefined" && Boolean(navigator.webdriver);
    if (shouldAutoOpenWizard({ done: isWizardDone(), isDocsDemo, isWebDriver })) {
      setOpen(true);
    }

    const onOpen = () => {
      syncAppearance();
      setStep(0);
      setCreatedName(null);
      setOpen(true);
    };
    window.addEventListener(OPEN_ONBOARDING_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_ONBOARDING_EVENT, onOpen);
  }, []);

  const { busy: createBusy, error: createError, submit: handleCreateProject } = useSubmit(async () => {
    const trimmed = projectName.trim();
    if (!trimmed) return;
    const p = await getContainer().projects.manageProject.create({ name: trimmed });
    await refresh();
    setProject(p.id);
    setCreatedName(p.name);
    setProjectName("");
    setStep(2);
  });

  const { busy: sampleBusy, error: sampleError, submit: handleLoadSample } = useSubmit(async () => {
    const { projectId } = await seedSampleProject({
      createProject: (title) => getContainer().projects.manageProject.create({ name: title }),
      seedStarterItems: async (pid) => {
        setProject(pid);
        const c = getContainer();
        await Promise.allSettled([
          c.papers.addPaper.addManual({
            title: "Attention Is All You Need",
            authors: ["Ashish Vaswani", "Noam Shazeer", "Niki Parmar"],
            year: 2017,
            doi: "10.48550/arXiv.1706.03762",
            url: "https://arxiv.org/abs/1706.03762",
          }),
          c.vault.manageVaultPage.add({
            title: "Welcome to WeaveForge",
            body: "# Welcome\n\nStart writing in Markdown or switch to the pen tool for handwritten notes.\n\nLink to papers and notes with `[[Attention Is All You Need]]`.\n",
          }),
          c.experiments.manageExperiment.add({
            name: "baseline-run",
            hypothesis: "Establish a clean baseline before iterating.",
            status: "planned",
          }),
          c.logbook.addLogEntry.add({
            body: "Created sample workspace to explore papers, notes, and experiments.",
            kind: "daily",
          }),
        ]);
      },
    });
    await refresh();
    setProject(projectId);
    setCreatedName("Sample workspace");
    setStep(2);
  });

  if (!open) return null;

  const currentStep = WIZARD_STEPS[step] ?? WIZARD_STEPS[0]!;
  const isLast = step === WIZARD_STEPS.length - 1;
  const finish = () => {
    markWizardDone();
    setOpen(false);
  };
  const jumpTo = (href: string) => {
    markWizardDone();
    setOpen(false);
    router.push(href);
  };

  const applyMode = (nextMode: ThemeMode) => {
    setMode(nextMode);
    persistThemeChange({ mode: nextMode });
  };
  const applyThemeChoice = (id: string) => {
    if (mode === "dark") {
      setDarkTheme(id);
      persistThemeChange({ mode: "dark", darkTheme: id });
    } else {
      setLightTheme(id);
      persistThemeChange({ mode: "light", lightTheme: id });
    }
  };
  const applySurfaceChoice = (next: SurfaceStyle) => {
    setSurfaces(next);
    persistThemeChange({ surfaces: next });
  };
  const applyTintChoice = (next: CardTint) => {
    setCardTint(next);
    persistThemeChange({ cardTint: next });
  };

  const themeOptions = mode === "dark" ? DARK_THEME_OPTIONS : LIGHT_THEME_OPTIONS;
  const activeTheme = mode === "dark" ? darkTheme : lightTheme;

  const onFormSubmit = (e: FormEvent) => {
    void handleCreateProject(e);
  };

  return (
    <Modal title={`Welcome to WeaveForge (${step + 1} / ${WIZARD_STEPS.length})`} onClose={finish}>
      <div style={{ display: "grid", gap: 16, maxWidth: 520 }}>
        {/* Step indicator chips */}
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }} aria-label="Setup steps">
          {WIZARD_STEPS.map((s, idx) => (
            <Button
              key={s.id}
              variant={idx === step ? "primary" : "ghost"}
              size="sm"
              onClick={() => setStep(idx)}
            >
              {idx + 1}. {s.label}
            </Button>
          ))}
        </div>

        <div>
          <h3 style={{ margin: "0 0 4px" }}>{currentStep.title}</h3>
          <p className="muted" style={{ margin: 0 }}>
            {currentStep.subtitle}
          </p>
        </div>

        {currentStep.id === "appearance" && (
          <div style={{ display: "grid", gap: 14 }}>
            <div style={{ display: "grid", gap: 6 }}>
              <span className="muted">Mode</span>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <Button
                  variant={mode === "light" ? "primary" : "secondary"}
                  size="sm"
                  onClick={() => applyMode("light")}
                >
                  Light
                </Button>
                <Button
                  variant={mode === "dark" ? "primary" : "secondary"}
                  size="sm"
                  onClick={() => applyMode("dark")}
                >
                  Dark
                </Button>
              </div>
            </div>

            <div style={{ display: "grid", gap: 6 }}>
              <span className="muted">Theme</span>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {themeOptions.map((opt) => (
                  <Button
                    key={opt.id}
                    variant={activeTheme === opt.id ? "primary" : "secondary"}
                    size="sm"
                    onClick={() => applyThemeChoice(opt.id)}
                  >
                    {opt.label}
                  </Button>
                ))}
              </div>
            </div>

            <div style={{ display: "grid", gap: 6 }}>
              <span className="muted">Surface style</span>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {SURFACE_STYLE_OPTIONS.map((opt) => (
                  <Button
                    key={opt.id}
                    variant={surfaces === opt.id ? "primary" : "secondary"}
                    size="sm"
                    onClick={() => applySurfaceChoice(opt.id)}
                  >
                    {opt.label}
                  </Button>
                ))}
              </div>
            </div>

            <div style={{ display: "grid", gap: 6 }}>
              <span className="muted">Card colour</span>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {CARD_TINT_OPTIONS.map((opt) => (
                  <Button
                    key={opt.id}
                    variant={cardTint === opt.id ? "primary" : "secondary"}
                    size="sm"
                    onClick={() => applyTintChoice(opt.id)}
                  >
                    {opt.label}
                  </Button>
                ))}
              </div>
            </div>
          </div>
        )}

        {currentStep.id === "project" && (
          <div style={{ display: "grid", gap: 14 }}>
            {createdName && (
              <p style={{ margin: 0 }}>
                Ready — opened <strong>{createdName}</strong>.
              </p>
            )}
            {projects.length > 0 && !createdName && (
              <p className="muted" style={{ margin: 0 }}>
                You already have {projects.length} project{projects.length === 1 ? "" : "s"}. You can
                create another below or click <strong>Next</strong> to continue.
              </p>
            )}

            <form className="add-form" onSubmit={onFormSubmit}>
              <div className="field">
                <label htmlFor="onboarding-project-name">Project name</label>
                <input
                  id="onboarding-project-name"
                  value={projectName}
                  onChange={(e) => setProjectName(e.target.value)}
                  placeholder="My Thesis, Lab Notes, or Reading Project"
                  autoFocus
                />
              </div>
              {createError && <FormError>{createError}</FormError>}
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <Button
                  type="submit"
                  variant="primary"
                  disabled={createBusy || sampleBusy || !projectName.trim()}
                >
                  {createBusy ? "Creating…" : "Create & open project"}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={createBusy || sampleBusy}
                  onClick={() => void handleLoadSample()}
                >
                  {sampleBusy ? "Loading sample…" : "Or load sample workspace"}
                </Button>
              </div>
              {sampleError && <FormError>{sampleError}</FormError>}
            </form>
          </div>
        )}

        {currentStep.id === "integrations" && (
          <div style={{ display: "grid", gap: 10 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
              <div>
                <strong>Zotero</strong>
                <p className="muted" style={{ margin: "2px 0 0" }}>
                  Pull from local Zotero 7 (no API key needed) or sync with your Zotero cloud library.
                </p>
              </div>
              <Button variant="secondary" size="sm" onClick={() => jumpTo("/settings#settings-integrations")}>
                Configure
              </Button>
            </div>

            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
              <div>
                <strong>Obsidian Plugins &amp; Mods</strong>
                <p className="muted" style={{ margin: "2px 0 0" }}>
                  Install compatible Obsidian community plugins in one click.
                </p>
              </div>
              <Button variant="secondary" size="sm" onClick={() => jumpTo("/settings#settings-mods")}>
                Browse mods
              </Button>
            </div>

            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
              <div>
                <strong>Local AI &amp; MCP</strong>
                <p className="muted" style={{ margin: "2px 0 0" }}>
                  Connect Claude, Codex, Cursor, or Gemini CLI over localhost with human review before any edit.
                </p>
              </div>
              <Button variant="secondary" size="sm" onClick={() => jumpTo("/settings#settings-ai")}>
                Connect AI
              </Button>
            </div>
          </div>
        )}

        {currentStep.id === "shortcuts" && (
          <div style={{ display: "grid", gap: 8 }}>
            <p style={{ margin: 0 }}>
              <strong>Ctrl+K / ⌘K</strong> — Jump to any note, paper, literature search, or command.
            </p>
            <p style={{ margin: 0 }}>
              <strong>Ctrl+Shift+L</strong> — Search OpenAlex, Semantic Scholar, and arXiv live.
            </p>
            <p style={{ margin: 0 }}>
              <strong>Workspace</strong> — Write in Markdown and handwrite with ink side by side.
            </p>
            <p style={{ margin: 0 }}>
              <strong>Plain files + Git</strong> — Your workspace stays in local files you own; re-open this
              setup guide anytime from Home.
            </p>
          </div>
        )}

        {/* Footer navigation */}
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
            paddingTop: 4,
          }}
        >
          <Button variant="ghost" size="sm" onClick={finish}>
            Skip
          </Button>
          <div style={{ display: "flex", gap: 8 }}>
            {step > 0 && (
              <Button variant="secondary" size="sm" onClick={() => setStep((s) => Math.max(0, s - 1))}>
                Back
              </Button>
            )}
            {isLast ? (
              <Button variant="primary" size="sm" onClick={finish}>
                Start using WeaveForge
              </Button>
            ) : (
              <Button
                variant="primary"
                size="sm"
                onClick={() => setStep((s) => Math.min(WIZARD_STEPS.length - 1, s + 1))}
              >
                Next
              </Button>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}
