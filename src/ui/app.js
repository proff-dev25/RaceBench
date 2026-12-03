/* RaceBench UI — vanilla JS SPA. Tabs: Scenarios | Results | Docs. Zero frameworks. */
(() => {
  "use strict";

  const PORT = window.XT_PORT;
  const $ = (sel, root = document) => root.querySelector(sel);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };

  /* ---------- API helper (XTransformPort propagation) ---------- */
  async function api(path, opts = {}) {
    const sep = path.includes("?") ? "&" : "?";
    const res = await fetch(`${path}${sep}XTransformPort=${PORT}`, {
      cache: "no-store",
      ...opts,
      headers: {
        ...(opts.body ? { "content-type": "application/json" } : {}),
        ...(opts.headers || {}),
      },
    });
    if (!res.ok) throw new Error(`API ${res.status} ${res.statusText}`);
    return res.json();
  }
  const get = (p) => api(p);
  const post = (p, body) => api(p, { method: "POST", body: JSON.stringify(body ?? {}) });

  function showError(on) {
    $("#error-banner").classList.toggle("hidden", !on);
  }
  async function guard(fn) {
    try {
      showError(false);
      return await fn();
    } catch (err) {
      console.error(err);
      showError(true);
      throw err;
    }
  }

  function skeleton(container, n = 3) {
    container.innerHTML = "";
    for (let i = 0; i < n; i++) container.appendChild(el("div", "skeleton"));
  }

  /* ---------- tabs (lazy) ---------- */
  const loaded = { scenarios: false, results: false, docs: false, creator: true };
  const loaders = { scenarios: loadScenarios, results: loadResults, docs: loadDocs, creator: null };
  const state = { history: null };

  function activate(name) {
    document.querySelectorAll(".tab").forEach((b) => {
      const on = b.dataset.tab === name;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", String(on));
    });
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${name}`));
    if (!loaded[name] && loaders[name]) loaders[name]().catch(() => {});
  }

  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => activate(btn.dataset.tab));
  });

  /* ---------- Scenarios tab ---------- */
  async function loadScenarios() {
    const panel = $("#tab-scenarios");
    skeleton(panel, 4);
    const [suite, fixture] = await guard(() => Promise.all([get("/api/scenarios"), get("/api/fixture/status")]));

    panel.innerHTML = "";
    panel.appendChild(fixtureCard(fixture));
    panel.appendChild(customRaceCard());
    panel.appendChild(scenarioListCard(suite));
    panel.appendChild(historyCard());
    loaded.scenarios = true;
    loadHistory();
  }

  /* ---------- Race any API (custom suite editor) ---------- */
  function customRaceCard() {
    const card = el("div", "card");
    const head = el("div", "row spread");
    head.appendChild(el("h2", "scenario-name", "Race any API"));
    card.appendChild(head);
    card.appendChild(
      el(
        "div",
        "muted",
        "Point RaceBench at any API on this machine or the internet: set the base URL and edit the scenario suite below (prefilled with the bundled demo suite). Same engine and invariants as the CLI.",
      ),
    );

    const row = el("div", "row");
    row.style.marginTop = "10px";
    const url = el("input", "text-input");
    url.id = "custom-base-url";
    url.spellcheck = false;
    url.placeholder = "http://127.0.0.1:3113";
    url.setAttribute("aria-label", "Target API base URL");
    const runBtn = el("button", "btn primary", "▶ Run suite");
    const resetBtn = el("button", "btn small", "Reset to demo");
    runBtn.style.marginLeft = "8px";
    resetBtn.style.marginLeft = "8px";
    row.append(url, runBtn, resetBtn);
    card.appendChild(row);

    const ta = document.createElement("textarea");
    ta.id = "custom-suite-json";
    ta.className = "suite-editor";
    ta.spellcheck = false;
    ta.rows = 14;
    ta.setAttribute("aria-label", "Scenario suite JSON");
    card.appendChild(ta);

    const status = el("div", "mono dim");
    status.id = "custom-suite-status";
    status.style.marginTop = "8px";
    card.appendChild(status);

    // prefill: base URL + raw bundled suite (full fidelity, incl. setup/verify)
    get("/api/suite")
      .then((raw) => {
        if (!url.value) url.value = raw.baseUrl || "";
        ta.value = JSON.stringify(raw, null, 2);
      })
      .catch(() => {
        status.textContent = "could not prefill from the bundled suite — paste your own suite JSON";
      });

    runBtn.addEventListener("click", async () => {
      const statusEl = $("#custom-suite-status");
      let suite;
      try {
        suite = JSON.parse(ta.value);
      } catch (err) {
        statusEl.textContent = "✗ suite JSON is not valid: " + err.message;
        return;
      }
      if (url.value.trim()) suite.baseUrl = url.value.trim();
      runBtn.disabled = true;
      statusEl.textContent = "running suite…";
      try {
        const report = await post("/api/run", { suite });
        statusEl.textContent = "✓ done — " + report.stats.pass + " pass · " + report.stats.fail + " fail · " + report.stats.error + " error";
        renderResults(report);
        loaded.results = true;
        activate("results");
        loadHistory(); // refresh the Recent runs card with this run
      } catch (err) {
        statusEl.textContent = "✗ " + (err && err.message ? err.message : "run failed");
      } finally {
        runBtn.disabled = false;
      }
    });

    resetBtn.addEventListener("click", () => {
      url.value = "";
      loaded.scenarios = false;
      loadScenarios().catch(() => {});
    });

    return card;
  }

  function fixtureCard(fixture) {
    const card = el("div", "card");
    const row = el("div", "row spread");
    const pill = el("span", `pill ${fixture.running ? "running" : "stopped"}`);
    const dot = el("span", "dot");
    pill.appendChild(dot);
    pill.appendChild(document.createTextNode(fixture.running ? "fixture running :3113" : "fixture stopped :3113"));
    const btns = el("div", "row");
    const start = el("button", "btn small", "Start fixture");
    const stop = el("button", "btn small", "Stop fixture");
    start.addEventListener("click", async () => {
      start.disabled = true;
      await guard(() => post("/api/fixture/start"));
      loaded.scenarios = false;
      loadScenarios().catch(() => {});
    });
    stop.addEventListener("click", async () => {
      stop.disabled = true;
      await guard(() => post("/api/fixture/stop"));
      loaded.scenarios = false;
      loadScenarios().catch(() => {});
    });
    btns.append(start, stop);
    row.append(pill, btns);
    const hint = el("div", "muted", "The demo fixture is a tiny API with planted concurrency bugs (port 3113). RaceBench spawns it on demand when you run scenarios.");
    hint.style.marginTop = "8px";
    card.append(row, hint);
    return card;
  }

  function scenarioListCard(suite) {
    const card = el("div", "card");
    const head = el("div", "row spread");
    const title = el("h2", "scenario-name", `${suite.name}`);
    const meta = el("span", "mono muted", `${suite.baseUrl} · ${suite.scenarios.length} scenarios`);
    const runAll = el("button", "btn primary", "Run all");
    runAll.addEventListener("click", () => runScenarios([]));
    head.append(title, runAll);
    card.append(head, meta);

    for (const s of suite.scenarios) {
      const row = el("div", "row spread");
      row.style.cssText = "border-top:1px solid var(--border);margin-top:12px;padding-top:12px;";
      const left = el("div");
      left.appendChild(el("h3", "scenario-name", s.name));
      left.appendChild(el("div", "mono dim", s.fireSpec));
      const inv = el("div", "invariant-line", s.invariantLine);
      left.appendChild(inv);
      const run = el("button", "btn small", "Run");
      run.addEventListener("click", () => runScenarios([s.name]));
      row.append(left, run);
      card.appendChild(row);
    }
    return card;
  }

  async function runScenarios(names) {
    const report = await guard(() => post("/api/run", names.length ? { scenarios: names } : {}));
    renderResults(report);
    loaded.results = true;
    activate("results");
    loadHistory(); // refresh the Recent runs card with this run
  }

  /* ---------- Results tab ---------- */
  async function loadResults() {
    const panel = $("#tab-results");
    skeleton(panel, 3);
    const report = await guard(() => get("/api/report"));
    panel.innerHTML = "";
    if (!report || !report.results) {
      panel.appendChild(el("div", "card muted", "No report yet — run a scenario from the Scenarios tab."));
      loaded.results = true;
      return;
    }
    renderResults(report);
    loaded.results = true;
  }

  /* ---------- Pro: history + export ---------- */
  function historyCard() {
    const card = el("div", "card");
    card.id = "history-card";
    const head = el("div", "row spread");
    head.appendChild(el("h2", "scenario-name", "Recent runs"));
    card.appendChild(head);
    card.appendChild(
      el("div", "muted", "The last runs across every target — click one to reopen its full report in the Results tab."),
    );
    const list = el("div", "history-list");
    list.id = "history-list";
    list.appendChild(el("div", "muted", "loading…"));
    card.appendChild(list);
    return card;
  }

  function renderHistory() {
    const list = $("#history-list");
    if (!list) return;
    const entries = state.history || [];
    list.innerHTML = "";
    if (!entries.length) {
      list.appendChild(el("div", "muted", "no runs recorded yet"));
      return;
    }
    for (const e of entries) {
      const t = String(e.at || "").replace("T", " ").slice(0, 19);
      const btn = el("button", "history-item");
      btn.type = "button";
      btn.appendChild(el("span", "history-target", e.target));
      btn.appendChild(el("span", "history-meta", `${t} · ${e.summary}`));
      btn.addEventListener("click", () => {
        renderResults(e.report);
        loaded.results = true;
        activate("results");
      });
      list.appendChild(btn);
    }
  }

  async function loadHistory() {
    try {
      const data = await get("/api/history");
      state.history = data.entries || [];
      renderHistory();
    } catch {
      /* history is a pro feature — never break the scenarios tab over it */
    }
  }

  async function downloadExport(format) {
    const res = await fetch(`/api/export?format=${format}&XTransformPort=${PORT}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = format === "md" ? "racebench-report.md" : "racebench-report.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  function exportRow() {
    const row = el("div", "export-row");
    const mk = (format, label) => {
      const b = el("button", "btn small", label);
      b.type = "button";
      b.addEventListener("click", async () => {
        const old = b.textContent;
        b.disabled = true;
        b.textContent = "…";
        try {
          await downloadExport(format);
          b.textContent = "✓ downloaded";
        } catch {
          b.textContent = "✗ failed";
          showError(true);
        } finally {
          setTimeout(() => {
            b.textContent = old;
            b.disabled = false;
          }, 1500);
        }
      });
      return b;
    };
    row.appendChild(mk("json", "⬇ JSON"));
    row.appendChild(mk("md", "⬇ MD"));
    row.appendChild(el("span", "muted", "download the current report"));
    return row;
  }

  function renderResults(report) {
    const panel = $("#tab-results");
    panel.innerHTML = "";
    panel.appendChild(exportRow());
    panel.appendChild(summaryStrip(report));
    for (const r of report.results) panel.appendChild(resultCard(r));
  }

  function summaryStrip(report) {
    const s = report.stats;
    const strip = el("div", "summary-strip");
    const add = (label, value, cls) => {
      const item = el("span");
      item.appendChild(el("span", "k", `${label} `));
      item.appendChild(el("span", cls || "", String(value)));
      strip.appendChild(item);
    };
    add("pass", s.pass, "pass");
    add("fail", s.fail, "fail");
    add("error", s.error, s.error > 0 ? "fail" : "");
    add("requests", s.totalRequests);
    add("duration", `${(s.durationMs / 1000).toFixed(2)}s`);
    if (s.latency) add("p50/p95", `${s.latency.p50}ms / ${s.latency.p95}ms`);
    const gen = el("span", "k", `· ${report.meta.baseUrl}`);
    strip.appendChild(gen);
    return strip;
  }

  function resultCard(r) {
    const card = el("div", "card");
    const head = el("div", "row spread");
    head.appendChild(el("h3", "scenario-name", r.scenario));
    const badge = el(
      "span",
      `badge-status ${r.status}`,
      r.status === "pass" ? "✓ PASS" : r.status === "fail" ? "✗ FAIL" : "⚠ ERROR",
    );
    head.appendChild(badge);
    card.appendChild(head);

    if (r.evidence) {
      const cls = r.status === "fail" ? "bad" : r.status === "error" ? "warn" : "good";
      card.appendChild(el("div", `evidence ${cls}`, r.evidence));
    }
    if (r.finding) {
      const p = el("p", "diagnosis");
      p.appendChild(el("span", "diagnosis-arrow", "→ Diagnosis: "));
      p.appendChild(document.createTextNode(r.finding.diagnosis));
      card.appendChild(p);
      const sevRow = el("div");
      sevRow.appendChild(el("span", `sev sev-${r.finding.severity}`, r.finding.id));
      sevRow.appendChild(el("span", `sev sev-${r.finding.severity}`, r.finding.severity));
      sevRow.appendChild(el("span", "muted", r.finding.title));
      card.appendChild(sevRow);
    }
    if (r.error) {
      card.appendChild(el("div", "evidence warn", "→ " + r.error));
    }
    if (r.verify && r.verify.value !== undefined) {
      card.appendChild(el("div", "mono dim", `verify ${r.verify.field ?? "(body)"} = ${JSON.stringify(r.verify.value)}`));
    }
    if (r.requests && r.requests.length) {
      card.appendChild(timelineBlock(r.requests));
    }
    const s2xx = (r.requests || []).filter((x) => x.ok).length;
    card.appendChild(
      el(
        "div",
        "mono dim stats-line",
        `${r.durationMs}ms · ${(r.requests || []).length} requests · ${s2xx} 2xx / ${(r.requests || []).length - s2xx} non-2xx`,
      ),
    );
    if (r.latency) {
      card.appendChild(
        el(
          "div",
          "mono dim stats-line",
          `latency — min ${r.latency.min}ms · p50 ${r.latency.p50}ms · p95 ${r.latency.p95}ms · max ${r.latency.max}ms`,
        ),
      );
    }
    return card;
  }

  /* Horizontal per-request timeline: x = startedAt offset scaled to run duration. */
  function timelineBlock(requests) {
    const block = el("div", "timeline-block");
    block.appendChild(el("div", "timeline-label", `request timeline — ${requests.length} parallel requests`));
    const tl = el("div", "timeline");

    const sorted = [...requests].sort((a, b) => a.startedAt - b.startedAt);
    const total = Math.max(...sorted.map((r) => r.startedAt + r.durationMs), 1);
    const width = tl.clientWidth || (tl.parentElement ? tl.parentElement.clientWidth : 0) || 640;
    const pxPerMs = Math.max(0, (width - sorted.length * 5) / total);

    let prev = 0;
    for (const r of sorted) {
      const bar = el("span", `tl-bar ${r.ok ? "tl-ok" : "tl-fail"}`);
      const gap = (r.startedAt - prev) * pxPerMs;
      if (gap > 0.5) bar.style.marginLeft = `${gap.toFixed(1)}px`;
      bar.title = `#${r.index} · ${r.status ?? "ERR"} · ${Math.round(r.durationMs)}ms`;
      tl.appendChild(bar);
      prev = r.startedAt;
    }
    block.appendChild(tl);

    const legend = el("div", "timeline-legend");
    legend.appendChild(document.createTextNode("start ≈ 0ms ·"));
    legend.appendChild(el("span", "swatch ok"));
    legend.appendChild(document.createTextNode("2xx"));
    legend.appendChild(el("span", "swatch fail"));
    legend.appendChild(document.createTextNode("non-2xx / error"));
    block.appendChild(legend);
    return block;
  }

  /* ---------- Docs tab ---------- */
  async function loadDocs() {
    const panel = $("#tab-docs");
    skeleton(panel, 5);
    const docs = await guard(() => get("/api/docs"));
    panel.innerHTML = "";
    const wrap = el("div", "docs");
    wrap.innerHTML = docs.html;
    panel.appendChild(wrap);
    loaded.docs = true;
  }

  activate("scenarios");
})();
