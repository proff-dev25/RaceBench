/**
 * RaceBench web server — Express on port 3104 (override with PORT).
 * Manages the bundled demo fixture (port 3113) as a child process, runs the
 * suite on boot and serves the vanilla-JS UI plus a JSON API.
 */
import express, { type Request, type Response } from "express";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderMarkdown, reportToMarkdown } from "../md";
import {
  VERSION,
  FIXTURE_PORT,
  bundledSuitePath,
  describeInvariant,
  docsPath,
  ensureFixture,
  isEndpointUp,
  loadSuite,
  runSuite,
  sleep,
  type RunReport,
  type Suite,
} from "../engine/index";

const PORT = Number(process.env.PORT) || 3104;
const FIXTURE_URL = `http://127.0.0.1:${FIXTURE_PORT}`;

const uiDir = fileURLToPath(new URL("../ui", import.meta.url));
const indexHtmlPath = fileURLToPath(new URL("../ui/index.html", import.meta.url));

let fixtureChild: ChildProcess | null = null;
let lastReport: RunReport | null = null;
let runBusy = false;
const bootedAt = Date.now();

// ------------------------------------------------------ run history (pro) ----
/** In-memory ring buffer of recent runs — newest first — for the UI history card. */
interface HistoryEntry {
  id: number;
  at: string;
  target: string;
  summary: string;
  report: RunReport;
}
const HISTORY_LIMIT = 8;
const history: HistoryEntry[] = [];
let historySeq = 0;

function recordRun(report: RunReport): void {
  history.unshift({
    id: ++historySeq,
    at: report.meta.generatedAt,
    target: report.meta.baseUrl,
    summary: `${report.stats.pass} pass · ${report.stats.fail} fail · ${report.stats.error} error · ${report.stats.totalRequests} req`,
    report,
  });
  if (history.length > HISTORY_LIMIT) history.pop();
}

// ------------------------------------------------------ custom race suites ----
/**
 * Resolve the run suite from a /api/run body, enabling "race any API":
 *   - `suite`     → full Suite JSON in the request body
 *   - `suitePath` → path to a suite JSON file on this machine (CLI parity)
 *   - `baseUrl`   → override the bundled suite's baseUrl
 *   - none        → the bundled demo suite (behavior unchanged)
 * Returns { suite, error } — error is a user-actionable message (→ HTTP 400).
 */
function resolveRunSuite(body: { suite?: unknown; suitePath?: unknown; baseUrl?: unknown }): { suite: Suite; error?: string } {
  const bundled = () => loadSuite(bundledSuitePath());
  if (body.suite === undefined && body.suitePath === undefined) {
    const suite = bundled();
    if (typeof body.baseUrl === "string" && body.baseUrl.trim()) suite.baseUrl = body.baseUrl.trim();
    return { suite };
  }

  let raw: unknown;
  if (body.suite !== undefined) {
    raw = body.suite;
  } else {
    const p = typeof body.suitePath === "string" ? body.suitePath.trim() : "";
    if (!p) return { suite: bundled(), error: '"suitePath" must be a non-empty string' };
    const abs = isAbsolutePath(p) ? p : joinCwd(p);
    if (!existsSync(abs)) return { suite: bundled(), error: `suite file does not exist: ${abs}` };
    if (!statSync(abs).isFile()) return { suite: bundled(), error: `suite path is not a file: ${abs}` };
    try {
      raw = JSON.parse(readFileSync(abs, "utf8"));
    } catch (err) {
      return { suite: bundled(), error: `suite file is not valid JSON: ${(err as Error).message}` };
    }
  }
  const validated = validateSuite(raw);
  if (validated.error) return { suite: bundled(), error: validated.error };
  const suite = validated.suite as Suite;
  if (typeof body.baseUrl === "string" && body.baseUrl.trim()) suite.baseUrl = body.baseUrl.trim();
  return { suite };
}

const isAbsolutePath = (p: string): boolean => p.startsWith("/");
const joinCwd = (p: string): string => `${process.cwd()}/${p}`;

function validateSuite(raw: unknown): { suite?: Suite; error?: string } {
  const fail = (msg: string) => ({ error: `invalid suite — ${msg}` });
  if (typeof raw !== "object" || raw === null) return fail("expected a JSON object");
  const s = raw as Record<string, unknown>;
  const baseUrl = typeof s.baseUrl === "string" ? s.baseUrl.trim() : "";
  if (!/^https?:\/\//.test(baseUrl)) return fail('"baseUrl" must start with http:// or https://');
  if (!Array.isArray(s.scenarios) || s.scenarios.length === 0) return fail('"scenarios" must be a non-empty array');

  const step = (v: unknown, where: string): { ok: true; value: { method: string; path: string; body?: unknown } } | { ok: false } => {
    if (typeof v !== "object" || v === null) return { ok: false };
    const st = v as Record<string, unknown>;
    if (typeof st.path !== "string" || !st.path.startsWith("/")) return { ok: false };
    const out: { method: string; path: string; body?: unknown } = {
      method: typeof st.method === "string" && st.method ? st.method.toUpperCase() : "GET",
      path: st.path,
    };
    if (st.body !== undefined) out.body = st.body;
    void where;
    return { ok: true, value: out };
  };

  const scenarios = [];
  for (let i = 0; i < s.scenarios.length; i++) {
    const r = s.scenarios[i];
    if (typeof r !== "object" || r === null) return fail(`scenarios[${i}] must be an object`);
    const sc = r as Record<string, unknown>;
    const fire = sc.fire;
    if (typeof fire !== "object" || fire === null) return fail(`scenarios[${i}].fire is required`);
    const f = fire as Record<string, unknown>;
    const count = Number(f.count ?? 1);
    if (!Number.isFinite(count) || count < 1) return fail(`scenarios[${i}].fire.count must be a number ≥ 1`);
    const fireReq = step(f.request, `scenarios[${i}].fire.request`);
    if (!fireReq.ok) return fail(`scenarios[${i}].fire.request must be { method, path } with path starting "/"`);

    const scenario: Record<string, unknown> = {
      name: typeof sc.name === "string" && sc.name.trim() ? sc.name.trim() : `scenario-${i + 1}`,
      fire: { count, request: fireReq.value },
    };

    if (sc.setup !== undefined) {
      if (!Array.isArray(sc.setup)) return fail(`scenarios[${i}].setup must be an array`);
      const steps = [];
      for (let j = 0; j < sc.setup.length; j++) {
        const st = step(sc.setup[j], `scenarios[${i}].setup[${j}]`);
        if (!st.ok) return fail(`scenarios[${i}].setup[${j}] must be { method, path } with path starting "/"`);
        steps.push(st.value);
      }
      scenario.setup = steps;
    }

    if (sc.verify !== undefined) {
      if (typeof sc.verify !== "object" || sc.verify === null) return fail(`scenarios[${i}].verify must be an object`);
      const vf = step((sc.verify as Record<string, unknown>).request, `scenarios[${i}].verify.request`);
      if (!vf.ok) return fail(`scenarios[${i}].verify.request must be { method, path } with path starting "/"`);
      const verify: Record<string, unknown> = { request: vf.value };
      const field = (sc.verify as Record<string, unknown>).field;
      if (typeof field === "string" && field) verify.field = field;
      scenario.verify = verify;
    }

    const inv = sc.invariant;
    if (typeof inv !== "object" || inv === null) return fail(`scenarios[${i}].invariant is required`);
    const iv = inv as Record<string, unknown>;
    const KINDS = ["exact-count", "at-most", "monotonic", "uniqueness"];
    if (typeof iv.kind !== "string" || !KINDS.includes(iv.kind)) {
      return fail(`scenarios[${i}].invariant.kind must be one of: ${KINDS.join(" | ")}`);
    }
    const invariant: Record<string, unknown> = { kind: iv.kind };
    if (iv.expectedSource !== undefined) invariant.expectedSource = iv.expectedSource;
    if (iv.expected !== undefined) invariant.expected = Number(iv.expected);
    if (iv.max !== undefined) invariant.max = Number(iv.max);
    if (iv.of !== undefined) invariant.of = iv.of;
    scenario.invariant = invariant;

    scenarios.push(scenario);
  }

  return { suite: { name: typeof s.name === "string" && s.name.trim() ? s.name.trim() : "custom-suite", baseUrl, scenarios } as unknown as Suite };
}

const app = express();
app.use(express.json());
app.use((_req, res, next) => {
  res.set("cache-control", "no-store");
  next();
});

async function fixtureUp(): Promise<boolean> {
  return isEndpointUp(FIXTURE_URL, 500);
}

async function startFixture(): Promise<void> {
  const handle = await ensureFixture(FIXTURE_URL);
  if (handle.spawned) fixtureChild = handle.child;
}

function stopFixture(): void {
  if (fixtureChild) {
    try {
      fixtureChild.kill("SIGTERM");
    } catch {
      /* already gone */
    }
    fixtureChild = null;
  }
}

app.get("/api/health", async (_req: Request, res: Response) => {
  res.json({
    ok: true,
    name: "racebench",
    version: VERSION,
    uptimeSec: Math.round((Date.now() - bootedAt) / 1000),
    fixtureRunning: await fixtureUp(),
  });
});

app.get("/api/scenarios", (_req: Request, res: Response) => {
  const suite = loadSuite(bundledSuitePath());
  res.json({
    name: suite.name,
    baseUrl: suite.baseUrl,
    scenarios: suite.scenarios.map((s) => ({
      name: s.name,
      fire: { count: s.fire.count, method: s.fire.request.method, path: s.fire.request.path },
      fireSpec: `${s.fire.request.method} ${s.fire.request.path} × ${s.fire.count} parallel`,
      invariant: s.invariant,
      invariantLine: describeInvariant(s),
    })),
  });
});

app.post("/api/run", async (req: Request, res: Response) => {
  if (runBusy) {
    res.status(409).json({ error: "a run is already in progress" });
    return;
  }
  runBusy = true;
  try {
    await startFixture();
    const { suite, error } = resolveRunSuite(req.body ?? {});
    if (error) {
      res.status(400).json({ error });
      return;
    }
    const subset = Array.isArray(req.body?.scenarios)
      ? req.body.scenarios.filter((s: unknown) => typeof s === "string" && s.length > 0)
      : undefined;
    lastReport = await runSuite(suite.baseUrl, suite.scenarios, subset);
    recordRun(lastReport);
    res.json(lastReport);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  } finally {
    runBusy = false;
  }
});

app.get("/api/history", (_req: Request, res: Response) => {
  res.json({
    entries: history.map((e) => ({ id: e.id, at: e.at, target: e.target, summary: e.summary, report: e.report })),
  });
});

app.get("/api/export", (req: Request, res: Response) => {
  if (!lastReport) {
    res.status(404).json({ error: "no report yet — run a suite first" });
    return;
  }
  const format = req.query.format === "md" ? "md" : "json";
  if (format === "md") {
    res.set("Content-Type", "text/markdown; charset=utf-8");
    res.set("Content-Disposition", 'attachment; filename="racebench-report.md"');
    res.send(reportToMarkdown(lastReport));
    return;
  }
  res.set("Content-Type", "application/json; charset=utf-8");
  res.set("Content-Disposition", 'attachment; filename="racebench-report.json"');
  res.send(JSON.stringify(lastReport, null, 2));
});

/** Raw bundled suite JSON — used by the UI scenario editor as the starting point. */
app.get("/api/suite", (_req: Request, res: Response) => {
  try {
    res.json(loadSuite(bundledSuitePath()));
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get("/api/report", (_req: Request, res: Response) => {
  res.json(lastReport);
});

app.get("/api/fixture/status", async (_req: Request, res: Response) => {
  res.json({ running: await fixtureUp(), pid: fixtureChild?.pid ?? null, port: FIXTURE_PORT });
});

app.post("/api/fixture/start", async (_req: Request, res: Response) => {
  try {
    await startFixture();
    res.json({ ok: true, running: await fixtureUp(), pid: fixtureChild?.pid ?? null });
  } catch (err) {
    res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

app.post("/api/fixture/stop", async (_req: Request, res: Response) => {
  stopFixture();
  // Wait until the port actually frees (SIGTERM teardown can take a moment),
  // so the response reflects reality rather than a dying socket.
  const deadline = Date.now() + 2000;
  let running = await fixtureUp();
  while (running && Date.now() < deadline) {
    await sleep(100);
    running = await fixtureUp();
  }
  res.json({ ok: true, running });
});

app.get("/api/docs", (_req: Request, res: Response) => {
  const markdown = readFileSync(docsPath(), "utf8");
  res.json({ markdown, html: renderMarkdown(markdown) });
});

app.get("/", (_req: Request, res: Response) => {
  const html = readFileSync(indexHtmlPath, "utf8").replaceAll("__XT_PORT__", String(PORT));
  res.type("html").send(html);
});

app.use(express.static(uiDir));

async function boot(): Promise<void> {
  try {
    await startFixture();
    console.log(`fixture ready on ${FIXTURE_PORT}`);
  } catch (err) {
    console.warn(`fixture boot failed (non-fatal): ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    const suite = loadSuite(bundledSuitePath());
    lastReport = await runSuite(suite.baseUrl, suite.scenarios);
    recordRun(lastReport);
    console.log(`initial suite run complete: ${lastReport.stats.pass} pass · ${lastReport.stats.fail} fail`);
  } catch (err) {
    console.warn(`initial run failed (non-fatal): ${err instanceof Error ? err.message : String(err)}`);
  }
}

app.listen(PORT, () => {
  console.log(`racebench listening on ${PORT}`);
  void boot();
});

function shutdown(): void {
  stopFixture();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("exit", () => {
  if (fixtureChild) {
    try {
      fixtureChild.kill("SIGTERM");
    } catch {
      /* already gone */
    }
  }
});
