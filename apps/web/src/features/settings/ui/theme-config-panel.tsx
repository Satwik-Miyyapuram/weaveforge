"use client";

import { useRef, useState } from "react";
import {
  THEME_CONFIG_MAX_BYTES,
  type ThemeConfig,
} from "@weaveforge/core";
import { persistThemeChange } from "@/lib/theme/theme-persistence";
import { convertVsCodeTheme, THEME_UPLOAD_MAX_BYTES } from "@/lib/theme/vscode-theme";
import { Button } from "@/components/button";
import { typedCore } from "@/lib/rust-core";

/**
 * Upload / remove a `config.json` theme file.
 *
 * The file is validated by `parseThemeConfig` before anything is applied or
 * stored, and rejection is all-or-nothing: half a palette is unreadable, so a
 * file with one bad color is not partially applied. Every problem the parser
 * found is listed, because "invalid file" with no path is useless when the
 * file has forty keys.
 */
export function ThemeConfigPanel({
  current,
  onChange,
}: {
  current: ThemeConfig | null;
  onChange: (config: ThemeConfig | null) => void;
}) {
  const [errors, setErrors] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  async function handleFile(file: File | null) {
    setErrors([]);
    if (!file) return;
    // Checked before reading, not after: the point of a cap is to avoid
    // pulling an arbitrarily large file into memory in the first place.
    if (file.size > THEME_UPLOAD_MAX_BYTES) {
      setErrors([`file: larger than ${Math.floor(THEME_UPLOAD_MAX_BYTES / 1024)} KB`]);
      return;
    }
    let text: string;
    try {
      text = await file.text();
    } catch {
      setErrors(["file: could not be read"]);
      return;
    }
    // Auto-detect VS Code color-theme JSON and map it into a WeaveForge config
    // before passing through Rust's `parseThemeConfig` validation boundary.
    const converted = convertVsCodeTheme(text, file.name);
    if (!converted && file.size > THEME_CONFIG_MAX_BYTES) {
      setErrors([`file: larger than ${Math.floor(THEME_CONFIG_MAX_BYTES / 1024)} KB`]);
      return;
    }
    const { config, errors: problems } = typedCore().parseThemeConfig(converted ?? text);
    if (!config) {
      setErrors(problems);
      return;
    }
    persistThemeChange({
      customTheme: config,
      mode: config.mode,
      surfaces: config.surfaces,
      reactiveMotion: config.reactiveMotion,
    });
    onChange(config);
  }

  function remove() {
    setErrors([]);
    persistThemeChange({ customTheme: null });
    onChange(null);
    if (inputRef.current) inputRef.current.value = "";
  }

  function downloadTemplate() {
    const blob = new Blob([typedCore().themeConfigTemplate()], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "config.json";
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="appearance-row appearance-row--stack">
      <div className="appearance-row-text">
        <label htmlFor="theme-config-file">Theme file</label>
        <p>
          Upload a WeaveForge <code>config.json</code> or a VS Code color theme <code>.json</code>{" "}
          to override colours, fonts and corner radii. Only recognised values are accepted.
        </p>
      </div>

      {/* The native file input is kept (it is what the label points at and
          what assistive tech announces) but hidden behind a plain button: its
          own "Choose file / No file chosen" chrome is the one control on the
          page that no theme can restyle. */}
      <div className="theme-config-actions">
        <input
          ref={inputRef}
          id="theme-config-file"
          className="sr-only"
          type="file"
          accept="application/json,.json"
          onChange={(e) => void handleFile(e.target.files?.[0] ?? null)}
        />
        <Button size="sm" onClick={() => inputRef.current?.click()}>
          Load file…
        </Button>
        <Button size="sm" onClick={downloadTemplate}>
          Template
        </Button>
        {current && (
          <Button size="sm" onClick={remove}>
            Remove
          </Button>
        )}
      </div>

      {current && !errors.length && (
        <p className="theme-config-active">
          Active: <strong>{current.name}</strong> — {Object.keys(current.vars).length} token{Object.keys(current.vars).length === 1 ? "" : "s"}.
        </p>
      )}

      {errors.length > 0 && (
        <div className="theme-config-errors" role="alert">
          <p className="error" style={{ margin: "8px 0 4px" }}>
            Theme file rejected — nothing was applied.
          </p>
          <ul>
            {errors.map((message) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
