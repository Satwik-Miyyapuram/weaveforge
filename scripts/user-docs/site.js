// Docs site behaviour: theme switch, steps and the demo app, search palette, topics drawer, vote.
// The generator also inlines a 1-line head script for no-flash; this file does not touch it.
(function () {
  "use strict";

  const KEY = "wf-docs-theme";
  const sel = document.querySelector("select[data-docs-theme]");

  function load(k) {
    try { return localStorage.getItem(k); } catch (e) { return null; }
  }
  function save(k, v) {
    try { localStorage.setItem(k, v); } catch (e) { /* storage may be blocked */ }
  }
  function ids() {
    return sel ? [...sel.options].map(o => o.value) : [];
  }
  function pickTheme() {
    const stored = load(KEY);
    if (stored && ids().includes(stored)) return stored;
    return window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  let theme = pickTheme();
  function applyTheme(t) {
    theme = t;
    document.documentElement.dataset.theme = t;
    if (sel) sel.value = t;
  }
  applyTheme(theme);
  if (sel) sel.addEventListener("change", () => {
    applyTheme(sel.value);
    save(KEY, sel.value);
    refreshViews();
  });

  // Steps: one active step per list (the filled circle). Beside each how-to sits a
  // live demo iframe: it lazy-loads as it approaches the viewport and stays open,
  // doing each step's **bold** control up to the active step and ringing it.
  const steps = [...document.querySelectorAll("ol.docs-steps:not(.docs-steps--static) > li.docs-step")];
  const boxes = [...document.querySelectorAll(".docs-view-frame")];
  const views = new Map(); // box -> { ol, src, start, title, iframe, booted, ticket, at, want }
  const byWin = new Map(); // contentWindow -> box

  function mode() {
    const opt = sel && sel.selectedOptions[0];
    const group = opt && opt.parentElement;
    return group && group.label === "Dark" ? "dark" : "light";
  }
  // "**Settings → Org**" means click Settings, then Org.
  function controls(li) {
    const bold = li && li.querySelector("strong");
    return bold ? bold.textContent.split("→").map(s => s.trim()).filter(Boolean) : [];
  }
  function ringCandidates(li) {
    if (!li) return [];
    return [...li.querySelectorAll("strong")]
      .flatMap(b => b.textContent.split("→").map(s => s.trim()).filter(Boolean));
  }
  function send(v, msg) {
    if (v.iframe && v.iframe.contentWindow) v.iframe.contentWindow.postMessage(msg, "*");
  }
  function scale(box) {
    const v = views.get(box);
    if (!v || !v.iframe) return;
    const w = parseFloat(v.iframe.style.width) || 1280;
    v.iframe.style.transform = "scale(" + box.clientWidth / w + ")";
  }
  function title(box) {
    const v = views.get(box);
    if (!v || !v.iframe) return;
    const li = v.ol && v.ol.querySelector(":scope > li.is-active");
    v.iframe.title = li ? li.textContent.trim() : v.title;
  }
  // (Re)load a box's demo iframe in the current docs theme.
  function loadBox(box) {
    const v = views.get(box);
    if (!v) return;
    v.at = 0;
    v.booted = false;
    v.ticket++;
    box.dataset.demo = "loading";
    if (!v.iframe) {
      const frame = document.createElement("iframe");
      frame.tabIndex = -1;
      frame.style.cssText = v.cssText;
      box.appendChild(frame);
      v.iframe = frame;
      scale(box);
      title(box);
    }
    const url = new URL(v.src);
    url.searchParams.set("docsTheme", theme);
    url.searchParams.set("docsMode", mode());
    v.iframe.src = url.href;
    if (v.iframe.contentWindow) byWin.set(v.iframe.contentWindow, box);
  }
  const near = new IntersectionObserver(entries => {
    entries.forEach(e => {
      if (!e.isIntersecting) return;
      const box = e.target;
      near.unobserve(box);
      const v = views.get(box);
      if (v && !v.iframe) loadBox(box);
    });
  }, { rootMargin: "400px 0px" });

  // Each demo iframe says when it has drawn (true), and when it has done its start steps (its ticket).
  window.addEventListener("message", e => {
    if (!e.data || !("docsReady" in e.data)) return;
    let box = byWin.get(e.source);
    if (!box) {
      for (const [b, v] of views) {
        if (v.iframe && v.iframe.contentWindow === e.source) {
          box = b;
          byWin.set(e.source, b);
          break;
        }
      }
    }
    if (!box) return;
    const v = views.get(box);
    if (e.data.docsReady === true) {
      v.booted = true;
      send(v, { docsStart: v.ticket, docsDo: v.start });
    } else if (e.data.docsReady === v.ticket) {
      delete box.dataset.demo;
      v.at = 1;
      go(box, v.want);
    }
  });

  // Walk the demo forward to step `n`; going back reloads the box cleanly and replays.
  function go(box, n) {
    const v = views.get(box);
    if (!v) return;
    v.want = n;
    if (!v.iframe) { loadBox(box); return; }
    if (!v.at) return;
    if (!v.ol) return send(v, { docsRing: null });
    if (n < v.at) return loadBox(box);
    const lis = [...v.ol.children];
    const todo = lis.slice(v.at - 1, n - 1).flatMap(controls);
    v.at = n;
    const ring = ringCandidates(lis[n - 1]);
    send(v, { docsDo: todo, docsRing: ring[0] || null, docsRingCandidates: ring });
  }
  const fit = new ResizeObserver(entries => entries.forEach(e => scale(e.target)));

  boxes.forEach(box => {
    const ph = box.querySelector("iframe");
    const fig = box.closest("figure");
    const howto = fig && fig.parentElement && fig.parentElement.matches(".docs-howto") ? fig.parentElement : null;
    views.set(box, {
      ol: howto && howto.querySelector("ol.docs-steps"),
      src: ph.dataset.src,
      start: JSON.parse(ph.dataset.docsDo || "[]"),
      title: ph.title,
      cssText: ph.style.cssText,
      iframe: null,
      booted: false,
      ticket: 0,
      at: 0,
      want: 1,
    });
    ph.remove();
    box.dataset.demo = "loading";
    fit.observe(box);
    near.observe(box);
    const dock = box.closest(".docs-demo-card");
    const resetBtn = dock && dock.querySelector("[data-docs-demo-reset]");
    if (resetBtn) resetBtn.addEventListener("click", () => loadBox(box));
  });

  function heading(li) {
    const ol = li.closest("ol");
    const box = ol && ol.parentElement.matches(".docs-howto") ? ol.parentElement : ol;
    let p = box ? box.previousElementSibling : null;
    while (p && p.tagName !== "H3") p = p.previousElementSibling;
    return p ? p.textContent.trim() : "";
  }
  function setActive(li) {
    const ol = li.parentElement;
    ol.querySelectorAll(":scope > li").forEach(s => {
      const on = s === li;
      s.classList.toggle("is-active", on);
      const btn = s.querySelector(":scope > button.docs-step-btn");
      if (btn) btn.setAttribute("aria-pressed", String(on));
    });
    const fig = ol.nextElementSibling;
    if (!fig || !fig.matches("figure[data-docs-steps-view]")) return;
    const box = fig.querySelector(".docs-view-frame");
    const cap = fig.querySelector("[data-docs-view-caption]");
    go(box, Number(li.dataset.step));
    title(box);
    if (cap) cap.textContent = heading(li) + " · step " + li.dataset.step;
  }
  function refreshViews() {
    for (const [box, v] of views) {
      if (v.iframe) loadBox(box);
    }
  }

  // Interactive steps use a native <button type="button"> for keyboard/AT operability
  // instead of a click handler on <li>, keeping nested <ul>/<ol> outside the button.
  steps.forEach(li => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "docs-step-btn";
    btn.setAttribute("aria-pressed", "false");
    const nested = [];
    while (li.firstChild) {
      const child = li.firstChild;
      if (child.nodeType === 1 && (child.tagName === "UL" || child.tagName === "OL")) {
        nested.push(child);
        li.removeChild(child);
      } else {
        btn.appendChild(child);
      }
    }
    btn.addEventListener("click", () => setActive(li));
    li.appendChild(btn);
    nested.forEach(n => li.appendChild(n));
  });
  document.querySelectorAll("ol.docs-steps:not(.docs-steps--static)").forEach(ol => {
    if (ol.firstElementChild) setActive(ol.firstElementChild);
  });

  // Search palette (<dialog> with native modal focus trapping and Escape handling)
  const box = document.querySelector("[data-docs-palette]");
  const input = document.querySelector("[data-docs-palette-input]");
  const list = document.querySelector("[data-docs-palette-list]");
  const data = window.DOCS_INDEX || [];
  const lc = v => (v || "").toLowerCase();
  const isDialog = box && box.tagName === "DIALOG";
  let returnFocus = null;

  function paletteOpen() {
    return isDialog ? box.open : !box.hidden;
  }
  function updateActiveOption(lis, activeIndex) {
    lis.forEach((li, idx) => {
      const on = idx === activeIndex;
      li.classList.toggle("is-active", on);
      li.setAttribute("aria-selected", String(on));
    });
    const active = lis[activeIndex];
    if (active && active.id) input.setAttribute("aria-activedescendant", active.id);
    else input.removeAttribute("aria-activedescendant");
  }
  function render(q) {
    const words = lc(q).split(/\s+/).filter(Boolean);
    let hits;
    if (!words.length) {
      hits = data.slice(0, 12);
    } else {
      hits = data.map(e => {
        const t = lc(e.title), s = lc(e.section), x = lc(e.text);
        let score = 0;
        for (const w of words) {
          let m = 0;
          if (t.includes(w)) m += 3;
          if (s.includes(w)) m += 2;
          if (x.includes(w)) m += 1;
          if (!m) return null;
          score += m;
        }
        return { e, score };
      }).filter(Boolean).sort((a, b) => b.score - a.score).slice(0, 12).map(r => r.e);
    }
    list.textContent = "";
    const lis = [];
    hits.forEach((e, i) => {
      const li = document.createElement("li");
      li.id = "docs-palette-opt-" + i;
      li.setAttribute("role", "option");
      const a = document.createElement("a");
      a.href = e.href;
      a.textContent = e.title;
      const small = document.createElement("small");
      small.textContent = e.section;
      a.appendChild(small);
      li.appendChild(a);
      list.appendChild(li);
      lis.push(li);
    });
    updateActiveOption(lis, lis.length ? 0 : -1);
  }
  function restoreFocus() {
    const target = returnFocus;
    returnFocus = null;
    if (target && typeof target.focus === "function" && target.isConnected) target.focus();
  }
  function open() {
    if (!paletteOpen()) {
      returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (isDialog && typeof box.showModal === "function") box.showModal();
      else {
        box.setAttribute("role", "dialog");
        box.setAttribute("aria-modal", "true");
        box.hidden = false;
      }
    }
    input.value = "";
    render("");
    input.focus();
  }
  function close() {
    if (!paletteOpen()) return;
    if (isDialog && typeof box.close === "function") box.close();
    else {
      box.hidden = true;
      restoreFocus();
    }
  }
  function move(d) {
    const lis = [...list.querySelectorAll("li")];
    if (!lis.length) return;
    let i = lis.findIndex(li => li.classList.contains("is-active"));
    i = Math.min(Math.max(i + d, 0), lis.length - 1);
    updateActiveOption(lis, i);
    lis[i].scrollIntoView({ block: "nearest" });
  }

  if (box && input && list) {
    if (isDialog) box.addEventListener("close", restoreFocus);
    input.addEventListener("input", () => render(input.value));
    input.addEventListener("keydown", e => {
      if (e.key === "ArrowDown") { move(1); e.preventDefault(); }
      else if (e.key === "ArrowUp") { move(-1); e.preventDefault(); }
      else if (e.key === "Enter") {
        const a = list.querySelector("li.is-active a");
        if (a) { e.preventDefault(); close(); location.href = a.href; }
      }
    });
    list.addEventListener("click", e => {
      if (e.target instanceof Element && e.target.closest("a")) close();
    });
    box.addEventListener("click", e => { if (e.target === box) close(); });
    document.querySelectorAll("[data-docs-search]").forEach(b => b.addEventListener("click", open));
    document.addEventListener("keydown", e => {
      if (e.key.toLowerCase() === "k" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        if (paletteOpen()) close(); else open();
      } else if (e.key === "/" && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || "")) {
        e.preventDefault();
        open();
      } else if (e.key === "Escape" && paletteOpen()) {
        close();
      }
    });
  }

  // Topics drawer: the menu button opens it at every width; backdrop, Escape or a link closes it.
  const menu = document.querySelector("[data-docs-menu]");
  const backdrop = document.querySelector("[data-docs-backdrop]");
  const tree = document.querySelector(".docs-tree");
  if (tree) {
    tree.inert = true;
    tree.setAttribute("aria-hidden", "true");
  }
  function drawer(open) {
    const wasOpen = document.body.classList.contains("docs-tree-open");
    document.body.classList.toggle("docs-tree-open", open);
    if (backdrop) backdrop.hidden = !open;
    if (menu) menu.setAttribute("aria-expanded", String(open));
    if (tree) {
      tree.inert = !open;
      tree.setAttribute("aria-hidden", String(!open));
    }
    if (open && tree) {
      const first = tree.querySelector("a[aria-current='page'], a");
      if (first) first.focus();
    } else if (!open && wasOpen && menu) {
      menu.focus();
    }
  }
  if (menu) menu.addEventListener("click", () => drawer(!document.body.classList.contains("docs-tree-open")));
  if (backdrop) backdrop.addEventListener("click", () => drawer(false));
  document.querySelectorAll(".docs-tree a").forEach(a => a.addEventListener("click", () => drawer(false)));
  document.addEventListener("keydown", e => { if (e.key === "Escape") drawer(false); });

  // "Did this help?": answered on this device only, nothing is sent.
  const vote = document.querySelector("[data-docs-vote]");
  if (vote) {
    const page = document.body.dataset.page;
    const show = v => {
      vote.querySelectorAll("button").forEach(b => { b.hidden = true; });
      const msg = vote.querySelector("[data-vote-" + v + "]");
      if (msg) msg.hidden = false;
    };
    const was = load("wf-docs-vote:" + page);
    if (was === "yes" || was === "no") show(was);
    vote.querySelectorAll("button[data-vote]").forEach(b => b.addEventListener("click", () => {
      save("wf-docs-vote:" + page, b.dataset.vote);
      show(b.dataset.vote);
    }));
  }
})();
