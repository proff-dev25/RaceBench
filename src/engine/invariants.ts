/**
 * Invariant evaluation: exact-count / at-most / monotonic / uniqueness.
 * Each evaluation returns a status, a numeric summary, one-line evidence and —
 * on failure — a Finding with a pinpointed diagnosis.
 */
import type { Finding, FindingId, InvariantSummary, RequestRecord, Scenario, Severity } from "./types";

export interface InvariantEvaluation {
  status: "pass" | "fail";
  summary: InvariantSummary;
  /** Human-readable one-line evidence. */
  evidence: string;
  finding?: Finding;
}

export function successCount(requests: RequestRecord[]): number {
  let n = 0;
  for (const r of requests) if (r.ok) n++;
  return n;
}

function finding(id: FindingId, severity: Severity, title: string, diagnosis: string): Finding {
  return { id, severity, title, diagnosis };
}

/** Dotted-path lookup into a JSON value ("counter", "data.items.0.total"). */
export function pickPath(value: unknown, path: string): unknown {
  let cur: unknown = value;
  for (const key of path.split(".")) {
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

/** One-line invariant description used by the CLI and the UI. */
export function describeInvariant(scenario: Scenario): string {
  const inv = scenario.invariant;
  const field = scenario.verify?.field ?? "value";
  switch (inv.kind) {
    case "exact-count":
      return inv.expectedSource === "fixed"
        ? `${field} must equal ${inv.expected}`
        : `${field} must equal number of 2xx responses`;
    case "at-most":
      return `2xx count must be ≤ ${inv.max}`;
    case "monotonic":
      return `${field} must never decrease across runs`;
    case "uniqueness":
      return `${inv.of ?? "body.id"} must be distinct across 2xx responses`;
  }
}

export interface EvaluateArgs {
  scenario: Scenario;
  requests: RequestRecord[];
  verifyValue?: unknown;
  /** Stored value from a previous run of the same scenario (monotonic). */
  previousValue?: unknown;
}

export function evaluateInvariant(args: EvaluateArgs): InvariantEvaluation {
  const { scenario, requests, verifyValue, previousValue } = args;
  const inv = scenario.invariant;
  const succ = successCount(requests);

  switch (inv.kind) {
    case "exact-count": {
      const expected = inv.expectedSource === "fixed" ? (inv.expected ?? 0) : succ;
      const actual = typeof verifyValue === "number" ? verifyValue : Number(verifyValue);
      const field = scenario.verify?.field ?? "value";
      if (!Number.isFinite(actual)) {
        return {
          status: "fail",
          summary: { expected },
          evidence: `expected ${expected} → verify field "${field}" missing or not numeric`,
          finding: finding(
            "RB-001",
            "high",
            "Could not verify exact-count",
            `Verify field "${field}" was missing or non-numeric in the verify response; cannot confirm ${expected} updates survived.`,
          ),
        };
      }
      if (actual === expected) {
        return { status: "pass", summary: { expected, actual }, evidence: `expected ${expected} → actual ${actual}` };
      }
      const lost = expected > actual ? expected - actual : 0;
      return {
        status: "fail",
        summary: { expected, actual },
        evidence: lost > 0 ? `expected ${expected} → actual ${actual} · ${lost} lost updates` : `expected ${expected} → actual ${actual}`,
        finding: finding(
          "RB-001",
          "high",
          lost > 0 ? `${lost} lost updates` : "Update count mismatch",
          lost > 0
            ? `Read-modify-write race: ${lost} updates were lost. Likely missing transaction / atomic UPDATE / idempotency key.`
            : `Read-modify-write race suspected: expected ${expected} but state holds ${actual}. Compare against a transaction / atomic UPDATE baseline.`,
        ),
      };
    }

    case "at-most": {
      const max = inv.max ?? 0;
      if (succ <= max) {
        return { status: "pass", summary: { actual: succ }, evidence: `2xx count ${succ} ≤ max ${max}` };
      }
      return {
        status: "fail",
        summary: { expected: max, actual: succ },
        evidence: `2xx count ${succ} > max ${max}`,
        finding: finding(
          "RB-002",
          "critical",
          `Oversell: ${succ} requests succeeded, limit was ${max}`,
          "Check-then-act race: stock oversold. Use atomic reserve (UPDATE ... WHERE stock > 0) or a lock.",
        ),
      };
    }

    case "monotonic": {
      const value = typeof verifyValue === "number" ? verifyValue : Number(verifyValue);
      const field = scenario.verify?.field ?? "value";
      if (!Number.isFinite(value)) {
        return {
          status: "fail",
          summary: {},
          evidence: `verify field "${field}" missing or not numeric`,
          finding: finding("RB-001", "medium", "Could not verify monotonicity", `Verify field "${field}" was missing or non-numeric.`),
        };
      }
      const prev = typeof previousValue === "number" ? previousValue : Number(previousValue);
      if (Number.isFinite(prev) && (value as number) < prev) {
        return {
          status: "fail",
          summary: { expected: prev, actual: value as number },
          evidence: `value ${value} < previous ${prev}`,
          finding: finding(
            "RB-001",
            "medium",
            "Monotonicity violated",
            `Value went backwards: previous run recorded ${prev}, this run observed ${value}. Check for resets, rollbacks or non-monotonic writes.`,
          ),
        };
      }
      const evidence =
        previousValue === undefined
          ? `value ${value} recorded (first observation)`
          : `value ${value} ≥ previous ${prev}`;
      return { status: "pass", summary: { actual: value as number }, evidence };
    }

    case "uniqueness": {
      const selector = inv.of ?? "body.id";
      const field = selector.startsWith("body.") ? selector.slice(5) : selector;
      const values: unknown[] = [];
      for (const r of requests) {
        if (!r.ok || r.body === null) continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(r.body);
        } catch {
          continue;
        }
        if (parsed && typeof parsed === "object") {
          const v = pickPath(parsed, field);
          if (v !== undefined) values.push(v);
        }
      }
      const distinct = new Set(values.map((v) => (typeof v === "object" ? JSON.stringify(v) : String(v))));
      const dupes = values.length - distinct.size;
      if (dupes === 0) {
        return {
          status: "pass",
          summary: { actual: distinct.size },
          evidence: `${distinct.size} unique of ${values.length} 2xx bodies`,
        };
      }
      return {
        status: "fail",
        summary: { expected: values.length, actual: distinct.size },
        evidence: `${distinct.size} unique of ${values.length} · ${dupes} duplicates`,
        finding: finding(
          "RB-003",
          "high",
          `${dupes} duplicate value(s) for ${selector}`,
          `Concurrent requests minted duplicate values for "${selector}". Rely on a DB unique constraint / sequence / DEFAULT instead of app-side read-modify-write generation.`,
        ),
      };
    }
  }
}
