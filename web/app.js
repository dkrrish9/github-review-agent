// Review agent activity viewer. Reads the records the agent writes under runs/:
//   runs/index.json            every reply, newest first (each entry is a meta.json)
//   runs/<id>/meta.json        the reply's details and its attempts
//   runs/<id>/attempt-<n>.*    one attempt's events (.jsonl), or agy's output (.txt)
//   runs/<id>/prompt.txt       the prompt sent to the model
//   runs/<id>/reply.md         the comment that was posted
"use strict";

const POLL_MS = 2500;
const OUTPUT_PREVIEW_CHARS = 3000;
const STATUS_LABELS = {
  queued: "Queued",
  running: "Running",
  posted: "Posted",
  failed: "Failed",
  post_failed: "Post failed",
  interrupted: "Interrupted",
};

const ROLE_LABELS = { admin: "Admin", contributor: "Contributor (review only)" };
const BOTTOM_SLACK = 56;
const WAIT_SHOWN_MS = 60000;

const state = {
  runs: [],
  indexText: "",
  selectedId: null,
  detailKey: "",
  shownId: null,
  renderSeq: 0,
  expanded: new Set(),
  polling: false,
  quickFilter: "all",
  activeTab: "timeline",
  manualTab: false,
  metaExpanded: false,
  followBottom: false,
  programmaticScrollUntil: 0,
  lastRunStatus: null,
  vmOnline: null,
};

// ---------------------------------------------------------------------------
// Small helpers (el, $, modelName, svgIcon and copyButton are in common.js)
// ---------------------------------------------------------------------------
function markdown(text) {
  const node = el("div", { class: "md" });
  node.innerHTML = DOMPurify.sanitize(marked.parse(text || "", { gfm: true }));
  for (const link of node.querySelectorAll("a")) {
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  }
  for (const pre of node.querySelectorAll("pre")) {
    if (!pre.querySelector("code")) continue;
    const wrap = el("div", { class: "code-wrap" });
    pre.parentNode.insertBefore(wrap, pre);
    wrap.appendChild(pre);
    wrap.appendChild(copyButton(() => pre.textContent || "", "Copy"));
  }
  return node;
}

function githubLink(url, text, cls = "") {
  return typeof url === "string" && url.startsWith("https://github.com/")
    ? el("a", { href: url, target: "_blank", rel: "noopener noreferrer", class: cls || null, text })
    : el("span", { text });
}

async function fetchText(path) {
  const response = await fetch(path, { cache: "no-store" });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response.text();
}

function parseJsonLines(text) {
  const events = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      // Partial line while the attempt is still being written
    }
  }
  return events;
}

function formatDuration(ms) {
  if (ms == null || Number.isNaN(ms) || ms < 0) return "";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
}

function between(start, end) {
  if (!start) return null;
  return (end ? Date.parse(end) : Date.now()) - Date.parse(start);
}

function timeAgo(iso) {
  const seconds = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  return `${Math.floor(seconds / 86400)} d ago`;
}

function liveDuration(start, end, prefix = "", suffix = "") {
  if (!start) return "";
  if (end) return `${prefix}${formatDuration(between(start, end))}${suffix}`;
  return el("span", {
    "data-live-since": start,
    "data-live-prefix": prefix,
    "data-live-suffix": suffix,
    text: `${prefix}${formatDuration(between(start, null))}${suffix}`,
  });
}

function liveAgo(iso) {
  if (!iso) return "";
  return el("span", { "data-ago-since": iso, text: timeAgo(iso) });
}

function formatTime(iso) {
  return iso ? new Date(iso).toLocaleString() : "";
}

function formatNumber(n) {
  return typeof n === "number" ? n.toLocaleString() : "";
}

function queuedRuns() {
  return state.runs.filter((run) => run.status === "queued").sort((a, b) => a.queue_seq - b.queue_seq);
}

function placeText(place) {
  if (place < 1) return "";
  if (place === 1) return "next in line";
  const suffix = place % 100 >= 11 && place % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][place % 10] || "th";
  return `${place}${suffix} in line`;
}

function statusBadge(status) {
  return el("span", { class: `badge status-${status}`, text: STATUS_LABELS[status] || status || "Unknown" });
}

function collapsibleOutput(text, isError, key) {
  const pre = el("pre", { class: isError ? "output error" : "output", "data-scroll-key": key });
  if (text.length <= OUTPUT_PREVIEW_CHARS || state.expanded.has(key)) {
    pre.textContent = text || "(no output)";
    return pre;
  }
  pre.textContent = text.slice(0, OUTPUT_PREVIEW_CHARS);
  const more = el("button", {
    class: "link-button",
    text: `Show all ${formatNumber(text.length)} characters`,
    onclick: () => {
      if (key) state.expanded.add(key);
      pre.textContent = text;
      more.remove();
    },
  });
  return el("div", {}, pre, more);
}

// ---------------------------------------------------------------------------
// Quick filters & run list
// ---------------------------------------------------------------------------
function syncQuickFilterButtons() {
  for (const btn of document.querySelectorAll("#quick-filters .filter-pill")) {
    btn.setAttribute("aria-pressed", String(btn.dataset.quick === state.quickFilter));
  }
}

function matchesQuickFilter(run) {
  switch (state.quickFilter) {
    case "live": return run.status === "running" || run.status === "queued";
    case "posted": return run.status === "posted";
    case "failed": return run.status === "failed" || run.status === "post_failed" || run.status === "interrupted";
    default: return true;
  }
}

function renderLiveBadge() {
  const badge = $("live");
  if (!badge || state.vmOnline === null) return;
  const running = state.runs.filter((run) => run.status === "running").length;
  badge.hidden = false;
  badge.classList.toggle("offline", !state.vmOnline);
  badge.textContent = state.vmOnline ? "Live" : "Offline";
  badge.title = state.vmOnline
    ? (running ? `VM online · ${running} active` : "VM online · polling live")
    : "Cannot reach VM — retrying...";
}

async function loadIndex() {
  let text;
  try {
    text = await fetchText("runs/index.json");
    state.vmOnline = true;
  } catch {
    state.vmOnline = false;
    renderLiveBadge();
    return false;
  }
  if (text === state.indexText) {
    renderLiveBadge();
    return false;
  }
  state.indexText = text;
  try {
    state.runs = JSON.parse(text);
  } catch {
    state.runs = [];
  }
  renderList();
  return true;
}

function renderList() {
  const query = $("filter").value.trim().toLowerCase();
  const status = $("status-filter").value;
  const queued = queuedRuns();
  const ordered = [...queued].reverse().concat(state.runs.filter((run) => run.status !== "queued"));
  const runs = ordered.filter((run) => {
    if (status && run.status !== status) return false;
    if (!status && !matchesQuickFilter(run)) return false;
    if (!query) return true;
    return [run.repo, run.author, run.comment, String(run.number)].join(" ").toLowerCase().includes(query);
  });

  const running = state.runs.filter((run) => run.status === "running").length;
  const posted = state.runs.filter((run) => run.status === "posted").length;
  const durations = state.runs
    .filter((run) => run.started_at && run.finished_at)
    .map((run) => between(run.started_at, run.finished_at))
    .filter((ms) => ms != null && ms >= 0);
  const avgMs = durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : null;

  $("summary").textContent = `${state.runs.length} ${state.runs.length === 1 ? "reply" : "replies"}` +
    (queued.length ? ` · ${queued.length} queued` : "");
  renderLiveBadge();
  $("empty").hidden = state.runs.length > 0;

  const statsEl = $("sidebar-stats");
  if (statsEl) {
    if (state.runs.length > 0) {
      const parts = [
        running ? `${running} running` : `${state.runs.length} ${state.runs.length === 1 ? "run" : "runs"}`,
        `${posted} posted`,
        queued.length ? `${queued.length} queued` : "",
        avgMs != null ? `avg ${formatDuration(avgMs)}` : "",
      ].filter(Boolean);
      statsEl.textContent = parts.join(" · ");
      statsEl.hidden = false;
    } else {
      statsEl.hidden = true;
    }
  }

  const list = $("runs");
  list.replaceChildren(
    ...runs.map((run) => {
      const model = run.answered_by?.model || run.requested_model || "";
      return el(
        "li",
        {},
        el(
          "a",
          { href: `#run=${encodeURIComponent(run.id)}`, class: run.id === state.selectedId ? "run selected" : "run" },
          el("div", { class: "run-top" }, el("strong", { text: `${run.repo} #${run.number}` }), statusBadge(run.status)),
          el("div", { class: "run-comment", text: run.comment || "" }),
          el(
            "div",
            { class: "run-meta" },
            `@${run.author}`,
            run.role === "contributor" ? " (contributor)" : "",
            ...(run.status === "queued"
              ? [" · queued ", liveAgo(run.queued_at), ` · ${placeText(queued.indexOf(run) + 1)}`]
              : [" · ", liveAgo(run.started_at)]),
            model ? ` · ${modelName(model)}` : "",
            run.finished_at ? ` · ${formatDuration(between(run.started_at, run.finished_at))}` : ""
          )
        )
      );
    })
  );
}

// ---------------------------------------------------------------------------
// Attempt timelines
// ---------------------------------------------------------------------------
function defaultIconForKind(kind) {
  switch (kind) {
    case "thinking": return "spark";
    case "tool": return "terminal";
    case "text": return "message";
    case "result": return "check";
    case "error": return "alert";
    default: return "dot";
  }
}

function toolMeta(name) {
  switch (name) {
    case "run_command":
    case "Bash":
      return { icon: "terminal", cls: "event-tool-cmd" };
    case "read_file":
    case "view_file":
    case "Read":
    case "Edit":
    case "Write":
      return { icon: "file", cls: "event-tool-file" };
    case "grep_search":
    case "find_by_name":
    case "search_web":
    case "Grep":
    case "Glob":
    case "WebSearch":
      return { icon: "search", cls: "event-tool" };
    default:
      return { icon: "terminal", cls: "event-tool" };
  }
}

function item(kind, label, body, extra = {}) {
  const iconName = extra.icon || defaultIconForKind(kind);
  const cls = `event event-${kind}${extra.eventClass ? " " + extra.eventClass : ""}${extra.nested ? " nested" : ""}`;
  return el("li", { class: cls },
    el("div", { class: "event-node" }, svgIcon(iconName, 12)),
    el("div", { class: "event-content" },
      extra.hideLabel ? null : el("div", { class: "event-label", text: label }),
      el("div", { class: "event-body" }, body)));
}

function toolCallBox(summary, copyable = false) {
  const code = el("code", { class: "tool-call", text: summary });
  if (!copyable) return code;
  return el("div", { class: "tool-call-wrap" }, code, copyButton(() => summary || "", "Copy"));
}

function toolResultText(block) {
  if (!block) return null;
  if (typeof block.content === "string") return block.content;
  if (Array.isArray(block.content)) {
    return block.content.map((part) => (part.type === "text" ? part.text : `[${part.type}]`)).join("\n");
  }
  return "";
}

function toolSummary(name, input, cwd) {
  const rel = (path) => (cwd && typeof path === "string" && path.startsWith(cwd + "/") ? path.slice(cwd.length + 1) : path);
  switch (name) {
    case "Bash": return input.command;
    case "Read": return rel(input.file_path) + (input.offset ? ` (from line ${input.offset})` : "");
    case "Grep": return `${input.pattern}${input.path ? " in " + rel(input.path) : ""}${input.glob ? " (" + input.glob + ")" : ""}`;
    case "Glob": return input.pattern + (input.path ? " in " + rel(input.path) : "");
    case "Edit":
    case "Write": return rel(input.file_path);
    case "WebFetch": return input.url;
    case "WebSearch": return input.query;
    case "Task":
    case "Agent": return input.description || "";
    default: return JSON.stringify(input);
  }
}

function resultFacts(result) {
  const usage = result.usage || {};
  const input = (usage.input_tokens || 0) + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0);
  const facts = [
    result.is_error ? "Ended with an error" : "Finished",
    result.num_turns != null ? `${result.num_turns} turns` : "",
    result.duration_ms != null ? formatDuration(result.duration_ms) : "",
    input ? `${formatNumber(input)} input tokens (${formatNumber(usage.cache_read_input_tokens || 0)} from cache)` : "",
    usage.output_tokens != null ? `${formatNumber(usage.output_tokens)} output tokens` : "",
    typeof result.total_cost_usd === "number" ? `about $${result.total_cost_usd.toFixed(2)} at API prices` : "",
  ].filter(Boolean);
  return facts.join(" · ");
}

function thinkingBody(text) {
  if (!text || !text.trim()) return el("span", { class: "muted", text: "(no summary)" });
  const node = el("div", { class: "thinking-text md" });
  node.innerHTML = DOMPurify.sanitize(marked.parse(text.trim(), { gfm: true, breaks: true }));
  for (const link of node.querySelectorAll("a")) {
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  }
  return node;
}

function thinkingPreview(text) {
  const first = (text || "")
    .split("\n")
    .map((line) => line.replace(/^[#>*\-\s]+/, "").replace(/\*\*/g, "").replace(/`/g, "").trim())
    .find(Boolean) || "";
  return first.length > 96 ? `${first.slice(0, 96)}…` : first;
}

function thinkingBlock(text, key, isRunning = false) {
  const trimmed = (text || "").trim();
  const defaultOpen = Boolean(isRunning) || trimmed.length <= 500;
  const details = el("details", { class: "thinking-box", "data-key": key, open: defaultOpen },
    el("summary", {},
      el("span", { class: "thinking-summary-meta", text: `Thinking · ${formatNumber(trimmed.length)} chars` }),
      el("span", { class: "thinking-preview", text: thinkingPreview(trimmed) })),
    thinkingBody(trimmed));
  return item("thinking", "Thinking", details, { hideLabel: true, icon: "spark" });
}

function renderCliAttempt(events, run, attempt) {
  const isRunning = attempt?.status === "running";
  const results = new Map();
  for (const event of events) {
    if (event.type !== "user" || !Array.isArray(event.message?.content)) continue;
    for (const block of event.message.content) {
      if (block.type === "tool_result") results.set(block.tool_use_id, block);
    }
  }

  let cwd = "";
  let thinkCount = 0;
  const items = [];
  for (const event of events) {
    const nested = Boolean(event.parent_tool_use_id);
    if (event.type === "system" && event.subtype === "init") {
      cwd = event.cwd || "";
      const where = cwd.includes("/worktree.") && run.checkout
        ? `the checkout of ${run.repo} at ${run.checkout}`
        : cwd || "?";
      items.push(item("session", "Started", `${modelName(event.model)} in ${where}`, { nested }));
    } else if (event.type === "assistant" && Array.isArray(event.message?.content)) {
      for (const block of event.message.content) {
        if (block.type === "thinking") {
          const t = thinkingBlock(block.thinking, `cli-think-${run.id}-${attempt?.n || 1}-${thinkCount++}`, isRunning);
          if (nested) t.classList.add("nested");
          items.push(t);
        } else if (block.type === "text" && block.text?.trim()) {
          items.push(item("text", "Claude", markdown(block.text), { nested }));
        } else if (block.type === "tool_use") {
          const output = results.get(block.id);
          const outputText = toolResultText(output);
          const summary = toolSummary(block.name, block.input || {}, cwd);
          const meta = toolMeta(block.name);
          items.push(item("tool", block.name, el("div", {},
            toolCallBox(summary, block.name === "Bash"),
            block.input?.description ? el("div", { class: "muted small", text: block.input.description }) : null,
            outputText == null
              ? el("div", { class: "muted small", text: "Waiting for output..." })
              : el("details", { "data-key": `out-${block.id}` },
                  el("summary", { text: output.is_error ? "Error output" : `Output (${formatNumber(outputText.length)} characters)` }),
                  collapsibleOutput(outputText, output.is_error, `out-${block.id}`))
          ), { nested, icon: meta.icon, eventClass: meta.cls }));
        }
      }
    } else if (event.type === "result") {
      items.push(item(event.is_error ? "error" : "result", "Result", el("div", {},
        el("div", { text: resultFacts(event) }),
        event.is_error && event.result ? el("pre", { class: "output error", text: event.result }) : null)));
    }
  }
  return items;
}

function agyToolSummary(name, params, cwd) {
  const rel = (path) => (cwd && typeof path === "string" && path.startsWith(cwd + "/") ? path.slice(cwd.length + 1) : path);
  const path = params.AbsolutePath || params.Path || params.FilePath || params.TargetFile || params.DirectoryPath;
  switch (name) {
    case "run_command": return params.CommandLine || JSON.stringify(params);
    case "grep_search": return `${params.Query || params.Pattern || ""}${params.SearchPath ? " in " + rel(params.SearchPath) : ""}`;
    case "find_by_name": return `${params.Pattern || ""}${params.SearchDirectory ? " in " + rel(params.SearchDirectory) : ""}`;
    default:
      if (path) {
        const lines = params.StartLine ? ` (lines ${params.StartLine}${params.EndLine ? "-" + params.EndLine : ""})` : "";
        return rel(path) + lines;
      }
      return JSON.stringify(params);
  }
}

function renderAgyAttempt(text, run, attempt) {
  const isRunning = attempt?.status === "running";
  const items = [];
  const steps = new Map();
  let cwd = "";
  let raw = [];
  const flushRaw = () => {
    if (!raw.length) return;
    if (raw.every((line) => /^root agent idle; waiting up to /.test(line))) {
      items.push(item("session", "Waiting", el("span", { class: "muted", text: raw.join("\n") })));
    } else {
      items.push(item("error", "agy", el("pre", { class: "output error", text: raw.join("\n") })));
    }
    raw = [];
  };
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      if (i < lines.length - 1) raw.push(line);
      return;
    }
    flushRaw();
    if (event.event === "init") {
      cwd = event.init?.cwd || "";
      const where = cwd.includes("/worktree.") && run.checkout ? `the checkout of ${run.repo} at ${run.checkout}` : cwd || "?";
      items.push(item("session", "Started", `${event.init?.model || "agy"} in ${where}`));
    } else if (event.event === "step_update") {
      const update = event.step_update || {};
      let step = steps.get(update.step_index);
      if (!step) {
        step = { index: update.step_index, type: update.step_type, text: "", thinking: "" };
        steps.set(update.step_index, step);
        items.push(step);
      }
      if (step.state !== "DONE" || update.state === "DONE") step.state = update.state || step.state;
      step.tool = update.tool_info || step.tool;
      step.name = update.tool_name || step.name;
      if (update.text_delta) step.text += update.text_delta;
      if (update.thinking_replace != null) step.thinking = update.thinking_replace;
      if (update.thinking_delta) step.thinking += update.thinking_delta;
      if (update.thinking) step.thinking += update.thinking;
    } else if (event.event === "result") {
      const result = event.result || {};
      const usage = result.usage || {};
      const facts = [
        result.status === "SUCCESS" ? "Finished" : `Ended: ${result.status || "?"}`,
        result.num_turns != null ? `${result.num_turns} turns` : "",
        result.duration_seconds ? formatDuration(result.duration_seconds * 1000) : "",
        usage.input_tokens != null ? `${formatNumber((usage.input_tokens || 0) + (usage.cache_read_tokens || 0))} input tokens (${formatNumber(usage.cache_read_tokens || 0)} from cache)` : "",
        usage.output_tokens != null ? `${formatNumber(usage.output_tokens)} output tokens` : "",
        usage.thinking_tokens ? `${formatNumber(usage.thinking_tokens)} thinking tokens` : "",
      ].filter(Boolean);
      items.push(item(result.status === "SUCCESS" ? "result" : "error", "Result", el("div", {},
        el("div", { text: facts.join(" · ") }),
        result.error ? el("pre", { class: "output error", text: result.error }) : null)));
    }
  });
  flushRaw();

  return items.flatMap((entry, idx) => {
    if (entry instanceof Node) return [entry];
    const step = entry;
    if (step.type === "tool") {
      const toolName = step.name || step.tool?.name || "tool";
      const params = step.tool?.parameters || {};
      const output = step.tool?.output;
      const summary = agyToolSummary(toolName, params, cwd);
      const key = `agy-${run.id}-${attempt?.n || 1}-${step.index ?? idx}`;
      const meta = toolMeta(toolName);
      return [item("tool", toolName, el("div", {},
        toolCallBox(summary, toolName === "run_command"),
        step.state === "ACTIVE"
          ? el("div", { class: "muted small", text: "Waiting for output..." })
          : output == null
            ? null
            : el("details", { "data-key": key },
                el("summary", { text: `Output (${formatNumber(String(output).length)} characters)` }),
                collapsibleOutput(String(output), false, key))), { icon: meta.icon, eventClass: meta.cls })];
    }
    if (step.type === "agent_response") {
      const out = [];
      if (step.thinking.trim()) {
        out.push(thinkingBlock(step.thinking, `agy-think-${run.id}-${attempt?.n || 1}-${step.index ?? idx}`, isRunning && step.state !== "DONE"));
      }
      if (step.text.trim()) out.push(item("text", "agy", markdown(step.text)));
      return out;
    }
    return [];
  });
}

function renderApiAttempt(events, run, attempt) {
  const isRunning = attempt?.status === "running";
  const blocks = [];
  let start = null;
  let end = null;
  const items = [];
  for (const event of events) {
    if (event.type === "message_start") start = event.message;
    else if (event.type === "content_block_start") {
      const block = event.content_block || {};
      blocks[event.index] = { type: block.type, text: block.text || block.thinking || "" };
    } else if (event.type === "content_block_delta") {
      const block = blocks[event.index];
      if (!block) continue;
      if (event.delta.type === "text_delta") block.text += event.delta.text;
      else if (event.delta.type === "thinking_delta") block.text += event.delta.thinking;
    } else if (event.type === "message_delta") end = event;
    else if (event.type === "error") {
      items.push(item("error", "Error", `${event.error?.type}: ${event.error?.message}`));
    } else if (event.type === "http_error") {
      let message = event.body;
      try { message = JSON.parse(event.body).error?.message || event.body; } catch {}
      items.push(item("error", `HTTP ${event.status}`, message));
    }
  }
  if (start) items.unshift(item("session", "Started", modelName(start.model)));
  blocks.filter(Boolean).forEach((block, idx) => {
    if (block.type === "thinking") {
      items.push(thinkingBlock(block.text, `api-think-${run.id}-${attempt?.n || 1}-${idx}`, isRunning));
    } else if (block.type === "text") {
      items.push(item("text", "Claude", markdown(block.text)));
    }
  });
  if (end) {
    const facts = [
      `Stopped: ${end.delta?.stop_reason}`,
      start?.usage ? `${formatNumber(start.usage.input_tokens)} input tokens` : "",
      end.usage ? `${formatNumber(end.usage.output_tokens)} output tokens` : "",
    ].filter(Boolean);
    items.push(item(end.delta?.stop_reason === "end_turn" ? "result" : "error", "Result", facts.join(" · ")));
  }
  return items;
}

function renderOpenAiAttempt(events, run, attempt) {
  const isRunning = attempt?.status === "running";
  let model = "";
  let reasoning = "";
  let text = "";
  let finishReason = "";
  let usage = null;
  const items = [];
  for (const event of events) {
    if (event.type === "http_error") {
      let message = event.body;
      try {
        const parsed = JSON.parse(event.body);
        message = parsed.error?.message || parsed.detail || parsed.message || event.body;
      } catch {}
      items.push(item("error", `HTTP ${event.status}`, message));
      continue;
    }
    if (event.error) {
      items.push(item("error", "Error", event.error?.message || String(event.error)));
      continue;
    }
    if (event.model && !model) model = event.model;
    if (event.usage) usage = event.usage;
    const choice = event.choices?.[0];
    if (!choice) continue;
    const delta = choice.delta || {};
    if (delta.reasoning_content) reasoning += delta.reasoning_content;
    else if (delta.reasoning) reasoning += delta.reasoning;
    if (delta.content) {
      if (delta.extra_content?.google?.thought) reasoning += delta.content.replace(/<\/?thought>/g, "");
      else text += delta.content;
    }
    if (choice.finish_reason) finishReason = choice.finish_reason;
  }
  text = text.replace(/<(?:think|thought)>([\s\S]*?)(?:<\/(?:think|thought)>|$)/g, (_, chunk) => {
    if (chunk.trim()) reasoning = reasoning ? `${reasoning}\n\n${chunk.trim()}` : chunk.trim();
    return "";
  });
  if (model) items.unshift(item("session", "Started", model));
  if (reasoning.trim()) {
    items.push(thinkingBlock(reasoning, `openai-think-${run.id}-${attempt?.n || 1}`, isRunning && !text.trim()));
  }
  if (text.trim()) items.push(item("text", "Response", markdown(text)));
  if (finishReason || usage) {
    const facts = [
      finishReason ? `Stopped: ${finishReason}` : "",
      usage?.prompt_tokens ? `${formatNumber(usage.prompt_tokens)} input tokens` : "",
      usage?.completion_tokens ? `${formatNumber(usage.completion_tokens)} output tokens` : "",
    ].filter(Boolean);
    items.push(item(finishReason === "stop" || !finishReason ? "result" : "error", "Result", facts.join(" · ")));
  }
  return items;
}

async function renderAttempt(run, attempt) {
  let body;
  try {
    const text = await fetchText(`runs/${encodeURIComponent(run.id)}/${encodeURIComponent(attempt.file)}`);
    if (attempt.backend === "agy" && attempt.file.endsWith(".txt")) {
      body = [item("text", "Output", collapsibleOutput(text, false, `attempt-${attempt.n}`))];
    } else if (attempt.backend === "agy") body = renderAgyAttempt(text, run, attempt);
    else {
      const events = parseJsonLines(text);
      if (attempt.backend === "claude-cli") body = renderCliAttempt(events, run, attempt);
      else if (["openai-api", "gemini-api", "nvidia-api", "openrouter-api"].includes(attempt.backend)) body = renderOpenAiAttempt(events, run, attempt);
      else body = renderApiAttempt(events, run, attempt);
    }
  } catch (error) {
    body = [item("error", "Missing", `The log for this attempt couldn't be loaded (${error.message}).`)];
  }
  if (attempt.status === "running") body.push(item("session", "Working", el("span", { class: "muted", text: "Still running..." })));

  const label = attempt.status === "ok" ? "answered" : attempt.status === "quota" ? "hit a usage limit" : attempt.status;
  return el("section", { class: "attempt" },
    el("h3", {},
      `Attempt ${attempt.n}: ${attempt.backend}, ${modelName(attempt.model)}`,
      el("span", { class: `badge attempt-${attempt.status}`, text: label }),
      el("span", { class: "attempt-meta" },
        liveDuration(attempt.started_at, attempt.finished_at, attempt.effort ? `effort ${attempt.effort} · ` : "", ""))),
    el("ol", { class: "timeline" }, body));
}

function renderBackendsChain(run) {
  const list = (run.backends || "").split(/\s+/).filter(Boolean);
  if (!list.length) return "";
  const attempts = run.attempts || [];
  const children = [];
  list.forEach((b, idx) => {
    if (idx > 0) children.push(el("span", { class: "backend-arrow", text: "→" }));
    let cls = "backend-pill";
    let label = b;
    if (run.answered_by?.backend === b) {
      cls = "backend-pill winner";
      label = `${b} · answered`;
    } else if (run.status === "running" && run.active_backend === b) {
      cls = "backend-pill active";
      label = `${b} · active`;
    } else if (attempts.some((a) => a.backend === b && (a.status === "quota" || a.status === "failed"))) {
      cls = "backend-pill failed";
      const failed = attempts.find((a) => a.backend === b && (a.status === "quota" || a.status === "failed"));
      label = `${b} · ${failed.status}`;
    }
    children.push(el("span", { class: cls, text: label }));
  });
  return el("div", { class: "backend-chain-wrap" }, el("span", { class: "backend-chain" }, children));
}

// ---------------------------------------------------------------------------
// Run detail
// ---------------------------------------------------------------------------
function metaItem(label, value, mono = false) {
  if (!value) return null;
  return el("div", { class: "meta-item" },
    el("div", { class: "meta-label", text: label }),
    el("div", { class: mono ? "meta-value mono" : "meta-value" }, value));
}

function metaRowFull(label, value) {
  if (!value) return null;
  return el("div", { class: "meta-row-full" },
    el("div", { class: "meta-label", text: label }),
    el("div", { class: "meta-value" }, value));
}

function nearBottom(node) {
  return node.scrollTop + node.clientHeight >= node.scrollHeight - BOTTOM_SLACK;
}

function swapDetail(sections, shouldFollow = false) {
  const detail = $("detail");
  const open = new Map([...detail.querySelectorAll("details[data-key]")].map((node) => [node.dataset.key, node.open]));
  const scrolled = new Map([...detail.querySelectorAll("[data-scroll-key]")].map((node) => [node.dataset.scrollKey, node.scrollTop]));
  const scroll = detail.scrollTop;
  const height = detail.scrollHeight;

  detail.replaceChildren(...sections);
  for (const node of detail.querySelectorAll("details[data-key]")) {
    if (open.has(node.dataset.key)) node.open = open.get(node.dataset.key);
  }
  for (const node of detail.querySelectorAll("[data-scroll-key]")) {
    const top = scrolled.get(node.dataset.scrollKey);
    if (top) node.scrollTop = top;
  }

  if (shouldFollow) {
    state.programmaticScrollUntil = Date.now() + 200;
    detail.scrollTop = detail.scrollHeight;
    $("jump").hidden = true;
    return false;
  }
  if (detail.scrollTop !== scroll) {
    state.programmaticScrollUntil = Date.now() + 120;
    detail.scrollTop = scroll;
  }
  return detail.scrollHeight > height && !nearBottom(detail);
}

async function renderDetail(force = false) {
  const id = state.selectedId;
  if (!id) return;

  let run;
  try {
    run = JSON.parse(await fetchText(`runs/${encodeURIComponent(id)}/meta.json`));
  } catch {
    if (id === state.selectedId) {
      swapDetail([el("p", { class: "muted placeholder", text: "This reply's record is gone (records are deleted after a week)." })]);
      state.shownId = null;
    }
    return;
  }

  const attemptSizes = [];
  for (const attempt of run.attempts || []) {
    try {
      const head = await fetch(`runs/${encodeURIComponent(id)}/${encodeURIComponent(attempt.file)}`, { method: "HEAD", cache: "no-store" });
      attemptSizes.push(head.headers.get("content-length"));
    } catch {
      attemptSizes.push("?");
    }
  }

  // Smart default tab: Timeline for live runs, Final Reply for posted runs
  if (!state.manualTab) {
    state.activeTab = (run.status === "posted" || run.status === "post_failed") ? "reply" : "timeline";
  }

  const place = run.status === "queued" ? queuedRuns().findIndex((queued) => queued.id === run.id) + 1 : 0;
  const key = JSON.stringify([run, attemptSizes, place, state.activeTab, state.metaExpanded]);
  if (id !== state.selectedId || (!force && key === state.detailKey)) return;
  state.detailKey = key;

  const seq = ++state.renderSeq;
  const stale = () => seq !== state.renderSeq || id !== state.selectedId;

  const isLiveRun = run.status === "running" || run.status === "queued";
  const wasSameRun = state.shownId === id;
  const justFinished = wasSameRun && (state.lastRunStatus === "running" || state.lastRunStatus === "queued") && !isLiveRun;

  // Fetch reply & prompt in parallel
  let replyText = null;
  if (run.status === "posted" || run.status === "post_failed") {
    try { replyText = await fetchText(`runs/${encodeURIComponent(id)}/reply.md`); } catch { replyText = null; }
  }
  let promptText = null;
  try { promptText = await fetchText(`runs/${encodeURIComponent(id)}/prompt.txt`); } catch { promptText = null; }

  const targetUrl = run.reply_url || run.url;

  // Sticky mobile master-detail top bar
  const mobileBar = el("div", { class: "mobile-detail-bar" },
    el("a", { href: "#", class: "back-btn" }, svgIcon("arrow-left", 14), "Runs"),
    el("span", { class: "mobile-detail-title", text: `${run.repo} #${run.number}` }),
    statusBadge(run.status),
    targetUrl
      ? el("a", { href: targetUrl, target: "_blank", rel: "noopener noreferrer", class: "mobile-gh-btn", "aria-label": "View on GitHub" },
          svgIcon("external", 14))
      : null);

  // Desktop header with actionable CTAs
  const header = el("div", { class: "detail-header" },
    el("div", { class: "detail-title-group" },
      el("h2", {}, githubLink(run.url, `${run.repo} #${run.number}`)),
      statusBadge(run.status)),
    el("div", { class: "detail-actions" },
      targetUrl
        ? el("a", { href: targetUrl, target: "_blank", rel: "noopener noreferrer", class: "cta-btn primary" },
            svgIcon("external", 13), "View on GitHub")
        : null,
      run.checkout ? copyButton(() => run.checkout, "Copy SHA", "", "git-commit") : null,
      replyText != null ? copyButton(() => replyText, "Copy Reply", "", "copy") : null));

  const comment = el("div", { class: "comment" },
    el("div", { class: "comment-meta" }, githubLink(run.comment_url, `@${run.author} commented`), ` · ${formatTime(run.started_at || run.queued_at)}`),
    el("div", { class: "comment-text", text: run.comment || "" }));

  const waited = between(run.queued_at, run.started_at);
  const gridItems = [
    metaItem("Queue", placeText(place)),
    metaItem("Waited", run.started_at && waited >= WAIT_SHOWN_MS ? formatDuration(waited) : ""),
    metaItem("Role", ROLE_LABELS[run.role] || ""),
    metaItem("Type", run.type),
    metaItem("Answered by", run.answered_by ? `${modelName(run.answered_by.model)}${run.answered_by.effort ? ` (${run.answered_by.effort})` : ""}` : ""),
    metaItem("Method", run.requested_method),
    metaItem("Model", run.requested_model ? modelName(run.requested_model) : ""),
    metaItem("Effort", run.effort),
    metaItem("Mode", run.review_mode === "hackathon" ? "Hackathon" : ""),
    metaItem("Stack lenses", run.stack_lenses),
    metaItem("API files", run.api_full_files),
    metaItem("Checkout", run.checkout ? `commit ${run.checkout}` : "", true),
    metaItem("Duration", run.started_at ? liveDuration(run.started_at, run.finished_at, "", run.finished_at ? "" : " so far") : ""),
  ].filter(Boolean);

  const summaryBits = [
    run.answered_by ? modelName(run.answered_by.model) : (run.requested_model ? modelName(run.requested_model) : ""),
    run.started_at ? liveDuration(run.started_at, run.finished_at, "", "") : "",
    run.stack_lenses || "",
  ].filter(Boolean);

  const metaCard = el("div", { class: `meta-card${state.metaExpanded ? " meta-open" : ""}` },
    el("div", { class: "meta-mobile-summary" },
      el("div", { class: "meta-summary-chips" },
        summaryBits.map((bit, i) => el("span", {}, i > 0 ? "· " : "", bit))),
      el("button", {
        type: "button",
        class: "meta-toggle-btn",
        "aria-expanded": String(state.metaExpanded),
        onclick: () => {
          state.metaExpanded = !state.metaExpanded;
          metaCard.classList.toggle("meta-open", state.metaExpanded);
          const btn = metaCard.querySelector(".meta-toggle-btn");
          if (btn) btn.setAttribute("aria-expanded", String(state.metaExpanded));
        },
      }, "Details", svgIcon("chevron-down", 13))),
    el("div", { class: "meta-card-body" },
      el("div", { class: "meta-grid" }, gridItems),
      metaRowFull("Backends", renderBackendsChain(run)),
      metaRowFull("CI", run.ci),
      metaRowFull("Repo rules", run.repo_rules)));

  const switchTab = (tab) => {
    if (state.activeTab === tab) return;
    state.manualTab = true;
    state.activeTab = tab;
    if (tab !== "timeline") $("jump").hidden = true;
    renderDetail(true);
  };

  const toggleAllBtn = state.activeTab === "timeline"
    ? el("button", {
        type: "button",
        id: "timeline-toggle-all",
        class: "ghost-btn",
        onclick: (ev) => {
          const disclosures = [...$("detail").querySelectorAll(".attempt details[data-key]")];
          const shouldOpen = disclosures.some((d) => !d.open);
          for (const d of disclosures) d.open = shouldOpen;
          ev.currentTarget.replaceChildren(
            svgIcon("chevrons-up-down", 13),
            el("span", { text: shouldOpen ? "Collapse all" : "Expand all" }));
        },
      }, svgIcon("chevrons-up-down", 13), el("span", { text: "Expand all" }))
    : null;

  const tabsBar = el("div", { class: "tabs-bar" },
    el("div", { class: "view-tabs", role: "tablist" },
      el("button", {
        type: "button",
        role: "tab",
        "aria-selected": String(state.activeTab === "timeline"),
        onclick: () => switchTab("timeline"),
      }, "Timeline", run.attempts?.length ? el("span", { class: "view-tab-meta", text: String(run.attempts.length) }) : null),
      el("button", {
        type: "button",
        role: "tab",
        "aria-selected": String(state.activeTab === "reply"),
        onclick: () => switchTab("reply"),
      }, "Final Reply"),
      el("button", {
        type: "button",
        role: "tab",
        "aria-selected": String(state.activeTab === "prompt"),
        onclick: () => switchTab("prompt"),
      }, "Prompt", promptText != null ? el("span", { class: "view-tab-meta", text: formatNumber(promptText.length) }) : null)),
    toggleAllBtn);

  const bodySections = [];
  if (state.activeTab === "timeline") {
    const attempts = await Promise.all((run.attempts || []).map((attempt) => renderAttempt(run, attempt)));
    const waiting = run.status === "queued"
      ? "Waiting for its turn. The bot answers one mention at a time, oldest first."
      : "Gathering the diff, CI results and the code checkout...";
    bodySections.push(...(attempts.length ? attempts : [el("p", { class: "muted", text: waiting })]));
  } else if (state.activeTab === "reply") {
    if (replyText != null) {
      const label = run.status === "posted" ? "Posted reply" : "Reply (posting it failed)";
      bodySections.push(el("div", { class: "panel-card" },
        el("div", { class: "panel-card-head" },
          el("strong", { text: label }),
          copyButton(() => replyText, "Copy reply")),
        el("div", { class: "reply" }, markdown(replyText))));
    } else {
      bodySections.push(el("div", { class: "panel-card muted", text: isLiveRun ? "Waiting for the final reply..." : "No final reply recorded for this run." }));
    }
  } else if (state.activeTab === "prompt") {
    if (promptText != null) {
      bodySections.push(el("div", { class: "panel-card" },
        el("div", { class: "panel-card-head" },
          el("strong", { text: `Prompt sent to the model (${formatNumber(promptText.length)} characters)` }),
          copyButton(() => promptText, "Copy prompt")),
        collapsibleOutput(promptText, false, "prompt")));
    } else {
      bodySections.push(el("div", { class: "panel-card muted", text: "The prompt hasn't been written yet." }));
    }
  }

  if (stale()) return;
  const inner = el("div", { class: "detail-inner" }, mobileBar, header, comment, metaCard, tabsBar, ...bodySections);

  if (!wasSameRun && isLiveRun) state.followBottom = true;
  const shouldFollow = state.activeTab === "timeline" && state.followBottom && (isLiveRun || justFinished);
  const grewBelow = swapDetail([inner], shouldFollow);

  // Sync Expand/Collapse button label with actual disclosure state
  if (state.activeTab === "timeline") {
    const btn = $("timeline-toggle-all");
    if (btn) {
      const disclosures = [...$("detail").querySelectorAll(".attempt details[data-key]")];
      const anyClosed = disclosures.some((d) => !d.open);
      btn.replaceChildren(
        svgIcon("chevrons-up-down", 13),
        el("span", { text: anyClosed ? "Expand all" : "Collapse all" }));
    }
  }

  state.shownId = id;
  state.lastRunStatus = run.status;
  if (wasSameRun && state.activeTab === "timeline" && grewBelow) $("jump").hidden = false;
}

// ---------------------------------------------------------------------------
// Routing and polling
// ---------------------------------------------------------------------------
function selectFromHash() {
  const match = /run=([^&]+)/.exec(location.hash);
  state.selectedId = match ? decodeURIComponent(match[1]) : null;
  state.detailKey = "";
  state.shownId = null;
  state.lastRunStatus = null;
  state.manualTab = false;
  state.metaExpanded = false;
  state.expanded.clear();
  const sel = state.runs.find((run) => run.id === state.selectedId);
  state.followBottom = Boolean(sel && (sel.status === "running" || sel.status === "queued"));
  $("jump").hidden = true;
  document.body.classList.toggle("has-selection", Boolean(state.selectedId));
  renderList();
  if (state.selectedId) {
    $("detail").replaceChildren(el("p", { class: "muted placeholder", text: "Loading..." }));
    state.programmaticScrollUntil = Date.now() + 120;
    $("detail").scrollTop = 0;
    renderDetail(true);
  }
}

async function poll() {
  if (state.polling) return;
  state.polling = true;
  try {
    const changed = await loadIndex();
    const selected = state.runs.find((run) => run.id === state.selectedId);
    if (selected && (changed || selected.status === "running" || selected.status === "queued" || state.detailKey === "")) await renderDetail();
  } finally {
    state.polling = false;
  }
}

$("filter").addEventListener("input", renderList);
$("status-filter").addEventListener("change", () => {
  state.quickFilter = "all";
  syncQuickFilterButtons();
  renderList();
});
for (const btn of document.querySelectorAll("#quick-filters .filter-pill")) {
  btn.addEventListener("click", () => {
    state.quickFilter = btn.dataset.quick || "all";
    $("status-filter").value = "";
    syncQuickFilterButtons();
    renderList();
  });
}
window.addEventListener("hashchange", selectFromHash);
$("detail").addEventListener("scroll", () => {
  if (Date.now() < state.programmaticScrollUntil) return;
  const detail = $("detail");
  if (nearBottom(detail)) {
    $("jump").hidden = true;
    const selected = state.runs.find((run) => run.id === state.selectedId);
    if (selected && (selected.status === "running" || selected.status === "queued") && state.activeTab === "timeline") {
      state.followBottom = true;
    }
  } else {
    state.followBottom = false;
  }
}, { passive: true });
$("jump").addEventListener("click", () => {
  const detail = $("detail");
  state.followBottom = true;
  state.programmaticScrollUntil = Date.now() + 500;
  detail.scrollTo({ top: detail.scrollHeight, behavior: "smooth" });
  $("jump").hidden = true;
});

function tickLiveTimers() {
  for (const node of document.querySelectorAll("[data-live-since]")) {
    const since = node.getAttribute("data-live-since");
    const prefix = node.getAttribute("data-live-prefix") || "";
    const suffix = node.getAttribute("data-live-suffix") || "";
    node.textContent = `${prefix}${formatDuration(between(since, null))}${suffix}`;
  }
  for (const node of document.querySelectorAll("[data-ago-since]")) {
    const since = node.getAttribute("data-ago-since");
    if (since) node.textContent = timeAgo(since);
  }
}

loadIndex().then(selectFromHash);
setInterval(poll, POLL_MS);
setInterval(tickLiveTimers, 1000);
