/**
 * Golden expectations for `npm run demo` / `racebench demo`.
 * Direction-stable planted bugs: counts and per-scenario verdicts must match.
 */
import type { RunReport } from "./types";

export const DEMO_GOLDEN_STATS = { pass: 4, fail: 4, error: 0 } as const;

/** Ordered list must match fixtures/demo-races/scenarios/demo.json execution order. */
export const DEMO_GOLDEN_RESULTS: ReadonlyArray<{ scenario: string; status: "pass" | "fail" }> = [
  { scenario: "counter: parallel increments are not lost", status: "fail" },
  { scenario: "counter: atomic increments preserve every update", status: "pass" },
  { scenario: "coupon: limited stock cannot be oversold", status: "fail" },
  { scenario: "coupon: atomic reserve never oversells", status: "pass" },
  { scenario: "coupon-code: parallel mints must be unique (RB-003)", status: "fail" },
  { scenario: "coupon-code: atomic mint never duplicates", status: "pass" },
  { scenario: "version: committed counter is monotonic across runs", status: "pass" },
  { scenario: "version: committed counter is monotonic across runs", status: "fail" },
];

export function verifyDemoGolden(report: RunReport): { ok: true } | { ok: false; reason: string } {
  const g = DEMO_GOLDEN_STATS;
  if (report.stats.error !== g.error) {
    return { ok: false, reason: `expected ${g.error} error(s), got ${report.stats.error}` };
  }
  if (report.stats.pass !== g.pass || report.stats.fail !== g.fail) {
    return {
      ok: false,
      reason: `expected ${g.pass} pass · ${g.fail} fail, got ${report.stats.pass} pass · ${report.stats.fail} fail`,
    };
  }
  if (report.results.length !== DEMO_GOLDEN_RESULTS.length) {
    return {
      ok: false,
      reason: `expected ${DEMO_GOLDEN_RESULTS.length} scenario results, got ${report.results.length}`,
    };
  }
  for (let i = 0; i < DEMO_GOLDEN_RESULTS.length; i++) {
    const exp = DEMO_GOLDEN_RESULTS[i];
    const got = report.results[i];
    if (got.scenario !== exp.scenario || got.status !== exp.status) {
      return {
        ok: false,
        reason: `scenario[${i}] expected ${exp.status.toUpperCase()} "${exp.scenario}", got ${got.status.toUpperCase()} "${got.scenario}"`,
      };
    }
  }
  return { ok: true };
}