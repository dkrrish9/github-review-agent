// Helpers shared by the activity page (app.js) and the settings page (settings.js)
"use strict";

const $ = (id) => document.getElementById(id);

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : String(child));
  }
  return node;
}

// claude-opus-5-5 -> Claude Opus 5.5
function modelName(id) {
  const match = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(id || "");
  if (!match) return id || "";
  const family = match[1][0].toUpperCase() + match[1].slice(1);
  return `Claude ${family} ${match[2]}${match[3] ? "." + match[3] : ""}`;
}

// Crisp stroke-only inline SVGs (no raw HTML injection, zero external deps)
const SVG_NS = "http://www.w3.org/2000/svg";
const ICON_PATHS = {
  sun: [
    ["circle", { cx: 12, cy: 12, r: 4 }],
    ["path", { d: "M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" }],
  ],
  moon: [
    ["path", { d: "M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" }],
  ],
  leaf: [
    ["path", { d: "M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z" }],
    ["path", { d: "M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12" }],
  ],
  monitor: [
    ["rect", { x: 2, y: 3, width: 20, height: 14, rx: 2 }],
    ["path", { d: "M8 21h8M12 17v4" }],
  ],
  terminal: [
    ["path", { d: "m4 17 6-6-6-6M12 19h8" }],
  ],
  file: [
    ["path", { d: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" }],
    ["path", { d: "M14 2v6h6M8 13h8M8 17h5" }],
  ],
  search: [
    ["circle", { cx: 11, cy: 11, r: 7 }],
    ["path", { d: "m20 20-3.5-3.5" }],
  ],
  spark: [
    ["path", { d: "M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" }],
  ],
  message: [
    ["path", { d: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" }],
  ],
  check: [
    ["path", { d: "M20 6 9 17l-5-5" }],
  ],
  "check-sm": [
    ["path", { d: "M19 7 9.5 16.5 5 12" }],
  ],
  alert: [
    ["circle", { cx: 12, cy: 12, r: 9 }],
    ["path", { d: "M12 8v5M12 16h.01" }],
  ],
  copy: [
    ["rect", { x: 9, y: 9, width: 13, height: 13, rx: 2 }],
    ["path", { d: "M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" }],
  ],
  "git-commit": [
    ["circle", { cx: 12, cy: 12, r: 3 }],
    ["path", { d: "M3 12h6M15 12h6" }],
  ],
  "arrow-left": [
    ["path", { d: "M19 12H5M12 19l-7-7 7-7" }],
  ],
  "chevron-down": [
    ["path", { d: "m6 9 6 6 6-6" }],
  ],
  "chevrons-up-down": [
    ["path", { d: "m7 15 5 5 5-5M7 9l5-5 5 5" }],
  ],
  external: [
    ["path", { d: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14 21 3" }],
  ],
  dot: [
    ["circle", { cx: 12, cy: 12, r: 3.5 }],
  ],
};

function svgIcon(name, size = 14) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.85");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("icon");
  const shapes = ICON_PATHS[name] || ICON_PATHS.dot;
  for (const [tag, attrs] of shapes) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    svg.appendChild(node);
  }
  return svg;
}

function copyButton(getText, label = "Copy", extraClass = "", icon = "copy") {
  let timer = null;
  const setLabel = (iconName, text, copied = false) => {
    btn.replaceChildren(svgIcon(iconName, 13), el("span", { text }));
    btn.classList.toggle("copied", copied);
  };
  const btn = el("button", {
    type: "button",
    class: `copy-btn${extraClass ? " " + extraClass : ""}`,
    "aria-label": label,
    onclick: async (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const text = typeof getText === "function" ? getText() : String(getText || "");
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
        } else {
          const area = document.createElement("textarea");
          area.value = text;
          area.style.position = "fixed";
          area.style.opacity = "0";
          document.body.appendChild(area);
          area.select();
          document.execCommand("copy");
          area.remove();
        }
        setLabel("check-sm", "Copied", true);
        clearTimeout(timer);
        timer = setTimeout(() => setLabel(icon, label, false), 1500);
      } catch {
        setLabel("alert", "Failed", false);
        clearTimeout(timer);
        timer = setTimeout(() => setLabel(icon, label, false), 1500);
      }
    },
  });
  setLabel(icon, label, false);
  return btn;
}

// Theme preference popover: Carbon (default), Velvet, Graphite, Obsidian, Pine, Light, Auto
const THEME_KEY = "review-agent-theme";
const THEME_ORDER = ["carbon", "velvet", "graphite", "obsidian", "pine", "light", "auto"];
const THEME_META = {
  carbon: { label: "Claude", dot: "#D97757", ring: "#242320" },
  velvet: { label: "Velvet", dot: "#A5B4FC", ring: "#1D2030" },
  graphite: { label: "Graphite", dot: "#52A8FF", ring: "#121212" },
  obsidian: { label: "Obsidian", dot: "#7C8CFF", ring: "#12151C" },
  pine: { label: "Pine", dot: "#5EEAD4", ring: "#131A18" },
  light: { label: "Light", dot: "#4F46E5", ring: "#E7EBF2" },
  auto: { label: "Auto", dot: "linear-gradient(135deg, #D97757 50%, #F8F9FB 50%)", ring: "rgba(150,150,150,0.35)" },
};

function swatchDot(mode) {
  const meta = THEME_META[mode] || THEME_META.carbon;
  const dot = el("span", { class: "theme-swatch", "aria-hidden": "true" });
  dot.style.background = meta.dot;
  dot.style.boxShadow = `inset 0 0 0 1px ${meta.ring}`;
  return dot;
}

function readTheme() {
  try {
    let val = localStorage.getItem(THEME_KEY);
    if (!val || val === "dark") return "carbon";
    return THEME_ORDER.includes(val) ? val : "carbon";
  } catch {
    return "carbon";
  }
}

function applyTheme(mode, menuEl = null) {
  if (mode === "auto") {
    delete document.documentElement.dataset.theme;
  } else {
    document.documentElement.dataset.theme = mode;
  }
  const btn = $("theme-toggle");
  if (btn) {
    const meta = THEME_META[mode] || THEME_META.carbon;
    btn.replaceChildren(swatchDot(mode), el("span", { text: meta.label }), svgIcon("chevron-down", 12));
    btn.title = `Theme: ${meta.label} (click to choose)`;
    btn.setAttribute("aria-label", `Theme: ${meta.label}`);
  }
  if (menuEl) {
    for (const item of menuEl.querySelectorAll(".theme-option")) {
      const active = item.dataset.themeValue === mode;
      item.setAttribute("aria-checked", String(active));
      const check = item.querySelector(".theme-check");
      if (check) check.style.visibility = active ? "visible" : "hidden";
    }
  }
}

function initThemeToggle() {
  let current = readTheme();
  const btn = $("theme-toggle");
  if (!btn) {
    applyTheme(current);
    return;
  }
  const picker = btn.closest(".theme-picker") || btn.parentElement;
  const menu = el("div", { class: "theme-menu", role: "menu", hidden: true });

  const closeMenu = () => {
    menu.hidden = true;
    btn.setAttribute("aria-expanded", "false");
  };

  for (const mode of THEME_ORDER) {
    const meta = THEME_META[mode];
    const check = svgIcon("check-sm", 13);
    check.classList.add("theme-check");
    const opt = el("button", {
      type: "button",
      class: "theme-option",
      role: "menuitemradio",
      "data-theme-value": mode,
      "aria-checked": String(mode === current),
      onclick: (ev) => {
        ev.stopPropagation();
        current = mode;
        try {
          localStorage.setItem(THEME_KEY, mode);
        } catch {
          // Ignore storage errors
        }
        applyTheme(current, menu);
        closeMenu();
      },
    }, swatchDot(mode), el("span", { class: "theme-option-label", text: meta.label }), check);
    menu.appendChild(opt);
  }

  picker.appendChild(menu);
  applyTheme(current, menu);

  btn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const open = menu.hidden;
    menu.hidden = !open;
    btn.setAttribute("aria-expanded", String(open));
  });

  document.addEventListener("click", (ev) => {
    if (!menu.hidden && !picker.contains(ev.target)) closeMenu();
  });

  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && !menu.hidden) {
      closeMenu();
      btn.focus();
    }
  });
}

initThemeToggle();
