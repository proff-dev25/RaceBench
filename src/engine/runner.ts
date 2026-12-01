/**
 * Runner: setup → fire → verify → evaluate → report, per scenario.
 * Also hosts the bundled-fixture lifecycle helpers used by the CLI and server.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { fireConcurrent, sendOnce, urlFor } from "./http";
import { evaluateInvariant, pickPath, successCount } from "./invariants";
import type { LatencyStats, RequestRecord, RunReport, Scenario, ScenarioResult, Suite } from "./types";

export const VERSION = "0.1.0";
export const FIXTURE_PORT = 3113;

/** Monotonic memory: last observed value per scenario name (process-lifetime). */
const monotonicMemory = new Map<string, number>();

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function bundledSuitePath(): string {
  return fileURLToPath(new URL("../../fixtures/demo-races/scenarios/demo.json", import.meta.url));
}

export function fixtureServerPath(): string {
  return fileURLToPath(new URL("../../fixtures/demo-races/server.ts", import.meta.url));
}

export function docsPath(): string {
  return fileURLToPath(new URL("../../docs/DOCS.md", import.meta.url));
}

export function loadSuite(suitePath: string): Suite {
  const raw = readFileSync(suitePath, "utf8");
  const suite = JSON.parse(raw) as Suite;
  if (!suite || typeof suite.name !== "string" || typeof suite.baseUrl !== "string" || !Array.isArray(suite.scenarios)) {
    throw new Error(`invalid scenario suite at ${suitePath}: expected { name, baseUrl, scenarios[] }`);
  }
  return suite;
}

/** True when anything (ours or not) answers on baseUrl — any HTTP response counts. */
export async function isEndpointUp(baseUrl: string, timeoutMs = 800): Promise<boolean> {
  try {
    await fetch(urlFor(baseUrl, "/api/state"), { signal: AbortSignal.timeout(timeoutMs) });
    return true;
  } catch {
    return false;
  }
}

/**
 * Spawn the bundled race fixture. `process.execPath` runs it: Bun executes TS
 * directly; Node ≥ 23.6 strips types natively.
 */
export function spawnFixtureChild(): ChildProcess {
  return spawn(process.execPath, [fixtureServerPath()], { stdio: "ignore" });
}

export async function waitForEndpoint(baseUrl: string, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isEndpointUp(baseUrl, 500)) return true;
    await sleep(150);
  }
  return false;
}

export interface FixtureHandle {
  spawned: boolean;
  child: ChildProcess | null;
}

/**
 * Guarantee something is listening on baseUrl; spawn the bundled fixture if not.
 * Caller MUST kill handle.child when handle.spawned === true.
 */
export async function ensureFixture(baseUrl: string, timeoutMs = 5000): Promise<FixtureHandle> {
  if (await isEndpointUp(baseUrl, 800)) return { spawned: false, child: null };
  const child = spawnFixtureChild();
  const up = await waitForEndpoint(baseUrl, timeoutMs);
  if (!up) {
    try {
      child.kill("SIGKILL");
    } catch {
      /* already gone */
    }
    throw new Error(
      `fixture at ${baseUrl} did not become ready within ${timeoutMs}ms ` +
        `(Node < 23.6 cannot run .ts children — use Bun, or start it manually with \`bun run dev:fixture\`)`,
    );
  }
  return { spawned: true, child };
}

export function filterScenarios(scenarios: Scenario[], substrings?: string[]): Scenario[] {
  if (!substrings || substrings.length === 0) return scenarios;
  const needles = substrings.map((s) => s.toLowerCase());
  return scenarios.filter((s) => needles.some((n) => s.name.toLowerCase().includes(n)));
}

/**
 * Latency percentiles (ms) over the fired requests. Nearest-rank on the sorted
 * durations; undefined when nothing fired (e.g. setup errors).
 */
export function latencyOf(requests: RequestRecord[]): LatencyStats | undefined {
  if (requests.length === 0) return undefined;
  const ds = requests.map((r) => r.durationMs).sort((a, b) => a - b);
  const at = (p: number): number => ds[Math.min(ds.length - 1, Math.round(p * (ds.length - 1)))];
  return { min: ds[0], p50: at(0.5), p95: at(0.95), max: ds[ds.length - 1] };
}

export async function runScenario(baseUrl: string, scenario: Scenario): Promise<ScenarioResult> {
  const t0 = performance.now();
  const elapsed = () => Math.round(performance.now() - t0);

  for (const step of scenario.setup ?? []) {
    const res = await sendOnce(baseUrl, step);
    if (!res.ok) {
      return {
        scenario: scenario.name,
        status: "error",
        requests: [],
        invariantSummary: {},
        durationMs: elapsed(),
        error: `setup ${step.method} ${step.path} failed (${res.status ?? res.error ?? "unknown"})`,
      };
    }
  }

  let requests: RequestRecord[] = [];
  try {
    requests = await fireConcurrent(baseUrl, scenario.fire);

    let verify: ScenarioResult["verify"];
    if (scenario.verify) {
      const res = await sendOnce(baseUrl, scenario.verify.request);
      if (!res.ok || res.json === undefined) {
        throw new Error(
          `verify ${scenario.verify.request.method} ${scenario.verify.request.path} failed (${res.status ?? res.error ?? "unparseable body"})`,
        );
      }
      const value = scenario.verify.field ? pickPath(res.json, scenario.verify.field) : res.json;
      verify = { field: scenario.verify.field, value };
    }

    const previousValue = monotonicMemory.get(scenario.name);
    const evaluation = evaluateInvariant({ scenario, requests, verifyValue: verify?.value, previousValue });
    if (scenario.invariant.kind === "monotonic" && typeof verify?.value === "number") {
      monotonicMemory.set(scenario.name, verify.value);
    }

    const result: ScenarioResult = {
      scenario: scenario.name,
      status: evaluation.status,
      requests,
      verify,
      invariantSummary: evaluation.summary,
      evidence: evaluation.evidence,
      finding: evaluation.finding,
      durationMs: elapsed(),
      latency: latencyOf(requests),
    };
    return result;
  } catch (err) {
    return {
      scenario: scenario.name,
      status: "error",
      requests,
      invariantSummary: {},
      durationMs: elapsed(),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function runSuite(baseUrl: string, scenarios: Scenario[], filter?: string[]): Promise<RunReport> {
  const t0 = performance.now();
  const selected = filterScenarios(scenarios, filter);
  const results: ScenarioResult[] = [];
  for (const scenario of selected) {
    results.push(await runScenario(baseUrl, scenario));
  }
  const stats = {
    pass: results.filter((r) => r.status === "pass").length,
    fail: results.filter((r) => r.status === "fail").length,
    error: results.filter((r) => r.status === "error").length,
    totalRequests: results.reduce((acc, r) => acc + r.requests.length, 0),
    durationMs: Math.round(performance.now() - t0),
    latency: latencyOf(results.flatMap((r) => r.requests)),
  };
  return {
    meta: { tool: "racebench", version: VERSION, generatedAt: new Date().toISOString(), baseUrl },
    results,
    stats,
  };
}

// successCount is re-exported for consumers that want it alongside runSuite.
export { successCount };
