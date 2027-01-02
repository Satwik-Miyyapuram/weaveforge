import { extractClipMetadata, isLoopbackApiUrl, parseProjectNames } from "./extract.js";

const DEFAULT_URL = "http://127.0.0.1:27123/mcp";
const $ = (id) => document.getElementById(id);

let activeMode = "paper";

async function loadSettings() {
  const stored = await chrome.storage.local.get(["apiUrl", "apiToken", "lastProject"]);
  return {
    apiUrl: stored.apiUrl || DEFAULT_URL,
    apiToken: stored.apiToken || "",
    lastProject: stored.lastProject || "",
  };
}

async function callMcp(apiUrl, apiToken, method, params = {}) {
  if (!isLoopbackApiUrl(apiUrl)) {
    throw new Error("Local API URL must use http://127.0.0.1 or http://localhost.");
  }
  const headers = { "Content-Type": "application/json" };
  if (apiToken) headers.Authorization = `Bearer ${apiToken}`;
  const res = await fetch(apiUrl, {
    method: "POST",
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method, params }),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: check that WeaveForge Desktop is running and your token is valid.`);
  }
  const data = await res.json();
  if (data.error) throw new Error(data.error.message || "MCP error");
  if (data.result?.isError) {
    throw new Error(data.result.content?.[0]?.text || "Tool call failed");
  }
  return data.result;
}

function setMode(mode) {
  activeMode = mode;
  $("tab-paper").classList.toggle("active", mode === "paper");
  $("tab-paper").setAttribute("aria-selected", String(mode === "paper"));
  $("tab-note").classList.toggle("active", mode === "note");
  $("tab-note").setAttribute("aria-selected", String(mode === "note"));
  $("paper-fields").classList.toggle("hidden", mode !== "paper");
  $("note-fields").classList.toggle("hidden", mode !== "note");
}

function setStatus(ok, text = "") {
  const dot = $("status-dot");
  dot.classList.toggle("ok", ok);
  dot.classList.toggle("err", !ok);
  const label = ok
    ? "Connected to WeaveForge"
    : text
      ? `Disconnected: ${text}`
      : "Disconnected from WeaveForge";
  dot.setAttribute("aria-label", label);
  dot.title = label;
  if (text) $("settings-msg").textContent = text;
}

async function refreshProjects(apiUrl, apiToken, lastProject) {
  try {
    const res = await callMcp(apiUrl, apiToken, "tools/call", {
      name: "list_projects",
      arguments: {},
    });
    const text = res?.content?.[0]?.text || "";
    const names = parseProjectNames(text);
    const select = $("project-select");
    select.innerHTML = "";
    if (names.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "Default project";
      select.appendChild(opt);
    } else {
      for (const name of names) {
        const opt = document.createElement("option");
        opt.value = name;
        opt.textContent = name;
        if (name === lastProject) opt.selected = true;
        select.appendChild(opt);
      }
    }
    setStatus(true, "Connected");
    return true;
  } catch (err) {
    setStatus(false, err.message);
    return false;
  }
}

async function readActiveTabSnapshot() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return { url: "", title: "" };
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const meta = (name) =>
          document.querySelector(`meta[name="${name}"]`)?.getAttribute("content") || "";
        const metas = (name) =>
          [...document.querySelectorAll(`meta[name="${name}"]`)]
            .map((el) => el.getAttribute("content") || "")
            .filter(Boolean);
        const rawDcId = meta("dc.identifier");
        const validDcDoi = /\b10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+/.test(rawDcId) ? rawDcId : "";
        return {
          url: location.href,
          title: document.title,
          citationTitle: meta("citation_title"),
          citationAuthors: metas("citation_author"),
          citationDoi: meta("citation_doi") || validDcDoi,
          citationDate: meta("citation_publication_date") || meta("citation_date"),
          selection: String(window.getSelection?.() || ""),
          textSample: (document.body?.innerText || "").slice(0, 2500),
        };
      },
    });
    return result || { url: tab.url || "", title: tab.title || "" };
  } catch {
    return { url: tab.url || "", title: tab.title || "" };
  }
}

async function init() {
  const { apiUrl, apiToken, lastProject } = await loadSettings();
  $("api-url").value = apiUrl;
  $("api-token").value = apiToken;

  if (!apiToken) {
    $("settings-panel").classList.remove("hidden");
  }

  const [snapshot] = await Promise.all([
    readActiveTabSnapshot(),
    apiToken ? refreshProjects(apiUrl, apiToken, lastProject) : Promise.resolve(false),
  ]);

  const clip = extractClipMetadata(snapshot);
  $("paper-title").value = clip.paper.title;
  $("paper-authors").value = clip.paper.authors.join(", ");
  $("paper-year").value = clip.paper.year ? String(clip.paper.year) : "";
  $("paper-doi").value = clip.paper.doi;
  $("paper-url").value = clip.paper.url;
  $("note-title").value = clip.note.title;
  $("note-body").value = clip.note.body;
  setMode(clip.isScholarly ? "paper" : "note");

  $("tab-paper").addEventListener("click", () => setMode("paper"));
  $("tab-note").addEventListener("click", () => setMode("note"));
  const tabList = [$("tab-paper"), $("tab-note")];
  for (const tab of tabList) {
    tab.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      const nextMode = activeMode === "paper" ? "note" : "paper";
      setMode(nextMode);
      $(nextMode === "paper" ? "tab-paper" : "tab-note").focus();
    });
  }
  $("toggle-settings").addEventListener("click", () => {
    $("settings-panel").classList.toggle("hidden");
  });

  $("save-settings").addEventListener("click", async () => {
    const nextUrl = $("api-url").value.trim() || DEFAULT_URL;
    const nextToken = $("api-token").value.trim();
    let parsedUrl;
    try {
      parsedUrl = new URL(nextUrl);
    } catch {
      setStatus(false, "Invalid Local API URL.");
      return;
    }
    if (!isLoopbackApiUrl(nextUrl)) {
      setStatus(false, "Local API URL must use http://127.0.0.1 or http://localhost.");
      return;
    }
    const isDefaultOrigin =
      parsedUrl.origin === "http://127.0.0.1:27123" ||
      parsedUrl.origin === "http://localhost:27123";
    if (!isDefaultOrigin && chrome.permissions?.request) {
      try {
        const granted = await chrome.permissions.request({
          origins: [`${parsedUrl.origin}/*`],
        });
        if (!granted) {
          setStatus(false, "Host permission denied for custom Local API port.");
          return;
        }
      } catch (err) {
        setStatus(false, err?.message || "Could not request host permission.");
        return;
      }
    }
    await chrome.storage.local.set({ apiUrl: nextUrl, apiToken: nextToken });
    const ok = await refreshProjects(nextUrl, nextToken, $("project-select").value);
    if (ok) $("settings-panel").classList.add("hidden");
  });

  $("project-select").addEventListener("change", async () => {
    await chrome.storage.local.set({ lastProject: $("project-select").value });
  });

  $("submit-btn").addEventListener("click", async () => {
    const btn = $("submit-btn");
    const msg = $("result-msg");
    msg.className = "msg";
    msg.textContent = "";
    btn.disabled = true;
    try {
      const cfg = await loadSettings();
      if (!cfg.apiToken) {
        $("settings-panel").classList.remove("hidden");
        throw new Error("Paste your local token first (Settings → AI & MCP).");
      }
      const project = $("project-select").value || undefined;
      if (activeMode === "paper") {
        const title = $("paper-title").value.trim();
        if (!title) throw new Error("Paper title is required.");
        const authors = $("paper-authors")
          .value.split(",")
          .map((a) => a.trim())
          .filter(Boolean);
        const yearVal = Number($("paper-year").value);
        const args = {
          title,
          ...(authors.length ? { authors } : {}),
          ...(Number.isInteger(yearVal) && yearVal >= 1000 ? { year: yearVal } : {}),
          ...($("paper-doi").value.trim() ? { doi: $("paper-doi").value.trim() } : {}),
          ...($("paper-url").value.trim() ? { url: $("paper-url").value.trim() } : {}),
          ...(project ? { project } : {}),
          rationale: "Clipped via WeaveForge Browser Clipper.",
        };
        await callMcp(cfg.apiUrl, cfg.apiToken, "tools/call", {
          name: "suggest_paper_add",
          arguments: args,
        });
        msg.className = "msg ok";
        msg.textContent = "Queued in WeaveForge AI Review (/ai-review) — approve to add.";
      } else {
        const title = $("note-title").value.trim();
        const body = $("note-body").value.trim();
        if (!title) throw new Error("Note title is required.");
        await callMcp(cfg.apiUrl, cfg.apiToken, "tools/call", {
          name: "suggest_note_create",
          arguments: {
            title,
            body: body || title,
            ...(project ? { project } : {}),
            rationale: "Clipped via WeaveForge Browser Clipper.",
          },
        });
        msg.className = "msg ok";
        msg.textContent = "Queued in WeaveForge AI Review (/ai-review) — approve to save.";
      }
    } catch (err) {
      msg.className = "msg err";
      msg.textContent = err.message || String(err);
    } finally {
      btn.disabled = false;
    }
  });
}

void init();
