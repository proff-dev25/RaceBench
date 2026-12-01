/**
 * RaceBench engine types — the declarative contract shared by scenario files,
 * the test engine, the CLI and the web UI.
 */

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** A single HTTP step used in setup lists, fire specs and verify calls. */
export interface HttpStep {
  method: HttpMethod | (string & {});
  path: string;
  body?: unknown;
}

export interface FireSpec {
  /** How many identical requests to fire concurrently (Promise.all). */
  count: number;
  request: HttpStep;
}

export type InvariantKind = "exact-count" | "at-most" | "monotonic" | "uniqueness";

export interface InvariantSpec {
  kind: InvariantKind;
  /**
   * exact-count: 'success-count' derives the expectation from the number of 2xx
   * fire responses; 'fixed' uses the `expected` value instead.
   */
  expectedSource?: "success-count" | "fixed";
  /** exact-count: fixed expected value (when expectedSource === 'fixed'). */
  expected?: number;
  /** at-most: maximum tolerated number of 2xx responses. */
  max?: number;
  /** uniqueness: response field selector, e.g. "body.code" (2xx bodies only). */
  of?: string;
}

export interface VerifySpec {
  /** Follow-up request (usually a GET) executed after the fire phase. */
  request: HttpStep;
  /** Dotted path into the JSON verify response, e.g. "counter" or "data.items.0.total". */
  field?: string;
}

export interface Scenario {
  name: string;
  /** Sequential requests executed before the fire phase (reset state, seed rows…). */
  setup?: HttpStep[];
  fire: FireSpec;
  verify?: VerifySpec;
  invariant: InvariantSpec;
}

export interface Suite {
  name: string;
  baseUrl: string;
  scenarios: Scenario[];
}

/** One fired request, recorded for the timeline. */
export interface RequestRecord {
  /** 0-based position in the fire batch. */
  index: number;
  /** ms offset from fire start (when this request was dispatched). */
  startedAt: number;
  durationMs: number;
  /** HTTP status; null on network error / timeout. */
  status: number | null;
  /** true when status is 2xx. */
  ok: boolean;
  /** Response body: JSON re-stringified if parseable, truncated to 300 chars. */
  body: string | null;
}

export type FindingId = "RB-001" | "RB-002" | "RB-003";
export type Severity = "critical" | "high" | "medium" | "low" | "info";

export interface Finding {
  id: FindingId;
  severity: Severity;
  title: string;
  diagnosis: string;
}

export interface VerifyOutcome {
  field?: string;
  value?: unknown;
}

export interface InvariantSummary {
  expected?: number;
  actual?: number;
}

/** Latency percentiles (ms) computed from the fired requests' durations. */
export interface LatencyStats {
  min: number;
  p50: number;
  p95: number;
  max: number;
}

export interface ScenarioResult {
  scenario: string;
  status: "pass" | "fail" | "error";
  requests: RequestRecord[];
  verify?: VerifyOutcome;
  invariantSummary: InvariantSummary;
  /** Human-readable one-line evidence, e.g. "expected 50 → actual 37 · 13 lost updates". */
  evidence?: string;
  finding?: Finding;
  durationMs: number;
  /** Latency percentiles over the fired requests (absent when nothing fired). */
  latency?: LatencyStats;
  /** Populated when status === 'error'. */
  error?: string;
}

export interface RunReport {
  meta: {
    tool: "racebench";
    version: string;
    generatedAt: string;
    baseUrl: string;
  };
  results: ScenarioResult[];
  stats: {
    pass: number;
    fail: number;
    error: number;
    totalRequests: number;
    durationMs: number;
    /** Latency percentiles over ALL fired requests in the run (absent when none). */
    latency?: LatencyStats;
  };
}
