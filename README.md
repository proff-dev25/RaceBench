# RaceBench

[![CI](https://img.shields.io/badge/CI-github--actions-1e2936?labelColor=0a0f16)](#)
[![license](https://img.shields.io/badge/license-MIT-f43f5e?labelColor=0a0f16)](LICENSE)
[![node](https://img.shields.io/badge/node-%E2%89%A520-10b981?labelColor=0a0f16)](#)
[![bun](https://img.shields.io/badge/bun-friendly-f43f5e?labelColor=0a0f16)](#)

**Fire 50 identical requests at your endpoint. Watch what survives.**

RaceBench runs declarative concurrency property tests against a live REST API:
fire N parallel requests (double-submits), then verify state invariants —
`exact-count`, `at-most`, `monotonic`, `uniqueness`. Lost updates and oversells
are pinpointed with per-request timelines. Buggy read-modify-write endpoints
FAIL; atomic endpoints PASS. CLI and web UI at parity.

## Why

Single-request test suites cannot see concurrency bugs. `const c = state.counter;
await sleep(5); state.counter = c + 1;` returns `200 OK` every time and still
loses 49 of 50 parallel updates. RaceBench turns that failure mode into a
property: *"the counter must equal the number of 2xx responses"* — and fails
with a diagnosis.

## Quickstart

```bash
bun install
bun run demo          # spawns the demo fixture, runs the suite, exits 0
bun run dev:fixture   # (optional) keep fixture running yourself
bun run dev           # web UI + API on http://localhost:3104
```

CLI:

```bash
bun run cli -- run --config demo            # exit 1 if any invariant fails
bun run cli -- run --config demo --json     # machine-readable RunReport
bun run cli -- scenarios demo               # list scenarios + invariants
```

## Expected demo outcome (golden)

The bundled fixture (`fixtures/demo-races/server.ts`, port 3113) is a
single-node **in-memory Express** app — it proves RaceBench detects
concurrency bugs in handlers, **not** that your production database or
multi-instance deployment is safe. Wire suites against staging with real
transactions, locks, and unique constraints for that.

The demo exercises **all four invariant kinds** (`exact-count`, `at-most`,
`uniqueness`, `monotonic`) with planted bugs beside correct counterparts:

| Scenario                                          | Invariant    | Result | Why                                    |
| ------------------------------------------------- | ------------ | ------ | -------------------------------------- |
| counter: parallel increments are not lost         | exact-count  | ✗ FAIL | read-modify-write across `await` loses most of 50 updates |
| counter: atomic increments preserve every update  | exact-count  | ✓ PASS | synchronous `+= 1`, nothing lost      |
| coupon: limited stock cannot be oversold          | at-most      | ✗ FAIL | check-then-act: ~all 25 requests succeed with stock 1     |
| coupon: atomic reserve never oversells            | at-most      | ✓ PASS | sync check + decrement, exactly 1 2xx |
| coupon-code: parallel mints must be unique (RB-003) | uniqueness | ✗ FAIL | racy seq bump mints duplicate `body.code` values |
| coupon-code: atomic mint never duplicates         | uniqueness   | ✓ PASS | sync seq — 25 distinct codes           |
| version: committed counter is monotonic (run 1)   | monotonic    | ✓ PASS | first observation records watermark 20 |
| version: committed counter is monotonic (run 2)   | monotonic    | ✗ FAIL | reset + single bump regresses vs prior run |

`npm run demo` prints **`4 pass · 4 fail (expected demo outcome)`** and exits
**0** only when every per-scenario verdict matches the golden manifest
(`src/engine/demo-golden.ts`); it exits **1** on any mismatch. `racebench run`
against your own API exits **1** when an invariant actually fails.

## Race any API

The Scenarios tab's **Race any API** card: set the target **base URL**, edit the **scenario suite JSON**
(prefilled with the bundled demo suite — keep the `setup[]` → `fire{count, request}` →
`verify{request, field}` → `invariant{kind, …}` shape) and press **▶ Run suite**. **Reset to demo**
restores the bundled suite.

- API: `POST /api/run` accepts a full `suite`, a `suitePath` (suite JSON on disk), and/or a `baseUrl` override · `GET /api/suite` returns the raw demo suite for editor prefill
- CLI parity: `racebench run --config /path/to/suite.json --base-url http://host:port` runs the same engine

## Pro features

- **Latency percentiles** — `min / p50 / p95 / max` per scenario and across the whole run, in the CLI output, the JSON report and every result card
- **Run history** — the last 8 runs with one-click reopen in Results (`GET /api/history`)
- **Report export** — `⬇ JSON` / `⬇ MD` GitHub-ready downloads (`GET /api/export?format=json|md`)
- **`--out <file>`** — write the full JSON report to a file from the CLI

## Docs

Full documentation — scenario spec reference, invariant table, architecture,
HTTP API, UI guide, writing scenarios for your API — lives in
[docs/DOCS.md](docs/DOCS.md) and is served at `/api/docs` and the Docs tab.

## License

MIT © 2026 Anik Paul — see [LICENSE](LICENSE).
