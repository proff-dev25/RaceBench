# RaceBench

**Fire 50 identical requests at your endpoint. Watch what survives.**

RaceBench runs *declarative concurrency property tests* against a live REST API.
It fires N parallel requests (double-submits), then verifies state invariants —
exact counts, at-most-K, monotonicity, uniqueness. Lost updates and oversells
get pinpointed with per-request timelines. Buggy read-modify-write endpoints
FAIL; atomic endpoints PASS. The CLI and the web UI are at parity.

---

## What is RaceBench

RaceBench is a developer tool — CLI plus local web UI — that stress-tests
concurrency properties of HTTP endpoints. You describe a *scenario* in a JSON
file: some setup calls, a fire spec (N identical parallel requests), an optional
verify call, and an invariant. The engine does the rest:

1. **setup** — run the setup requests sequentially (e.g. reset state).
2. **fire** — dispatch `count` identical requests concurrently via `Promise.all`,
   recording per-request timing: dispatch offset, duration, status, body.
3. **verify** — run one follow-up request (usually a `GET`) and pull a field
   out of the JSON response using a dotted path.
4. **evaluate** — check the invariant against the evidence and produce a
   pass/fail verdict plus a diagnosis when it fails.

Everything lands in a `RunReport` you can print, render, or consume as JSON.

## The problem

Double-submit a coupon link twice in the same second and you may redeem two
coupons from stock 1. Fire 50 parallel `POST /increment` at a handler shaped
like this:

```ts
const c = state.counter;   // read
await sleep(5);            // ...anything async here...
state.counter = c + 1;     // write
```

…and most of those updates vanish. Each request read the same value, then wrote
its own stale result back. The endpoint returns `200 OK` every time; nothing
looks wrong in a single-request test suite. Only a *property test* — "the
counter must equal the number of successful responses" — catches it. The same
shape of bug silently over-sells limited stock (`check-then-act`) and mints
duplicate identifiers (read-modify-write generation). RaceBench exists because
this class of bug ships to production constantly and is almost invisible to
example-based tests.

## Scenario spec reference

A suite is a JSON file:

```json
{
  "name": "demo-suite",
  "baseUrl": "http://127.0.0.1:3113",
  "scenarios": [ ... ]
}
```

Each scenario:

| Field        | Type             | Meaning                                                        |
| ------------ | ---------------- | -------------------------------------------------------------- |
| `name`       | string           | Human-readable identifier; used for `--scenario` filtering.    |
| `setup`      | `HttpStep[]`     | Sequential requests before firing (reset state, seed rows).    |
| `fire`       | `FireSpec`       | `{ count, request }` — N identical requests fired concurrently.|
| `verify`     | `VerifySpec`     | Optional follow-up request; `field` is a dotted JSON path.     |
| `invariant`  | `InvariantSpec`  | The property that must hold after the dust settles.            |

An `HttpStep` is `{ method, path, body? }`. A `VerifySpec` is
`{ request, field? }` — when `field` is omitted the whole JSON body counts.

### Invariant kinds

| Kind          | Fields                                  | Property checked                                                                  |
| ------------- | --------------------------------------- | --------------------------------------------------------------------------------- |
| `exact-count` | `expectedSource`, `expected`            | Verify field must equal the number of 2xx fire responses (`success-count`) or a fixed number (`fixed`). Mismatch ⇒ FAIL with `lost = expected − actual`. |
| `at-most`     | `max`                                   | Count of 2xx fire responses must be ≤ `max`. Non-2xx (409s) count as *failures* — exactly what oversell checks need. |
| `monotonic`   | —                                       | The verify value must never decrease across repeated runs (MVP: single verify; passes with the value recorded; fails only when a previous run stored a higher value). |
| `uniqueness`  | `of` (e.g. `"body.code"`)               | Every 2xx response body field must be distinct; duplicates ⇒ FAIL.                |

### Findings

Failures produce a structured finding:

- **RB-001** (high/medium) — lost updates / count mismatch: *"Read-modify-write
  race: N updates were lost. Likely missing transaction / atomic UPDATE /
  idempotency key."*
- **RB-002** (critical) — oversell: *"Check-then-act race: stock oversold. Use
  atomic reserve (UPDATE ... WHERE stock > 0) or a lock."*
- **RB-003** (high) — duplicates: *"Concurrent requests minted duplicate
  values... Rely on a DB unique constraint / sequence."*

## Features

- Declarative JSON scenario suites — no test framework, no code.
- True concurrency: `Promise.all` dispatch, per-request timing.
- Four invariant kinds with diagnosis text that names the likely bug pattern.
- CLI and web UI at parity: the same suite, the same report, the same evidence.
- Bundled demo fixture with four planted race bugs and four atomic counterparts
  covering all four invariant kinds.

## Architecture

```
racebench/
├── bin/racebench.mjs          # executable entry (tsx register → CLI)
├── src/
│   ├── engine/
│   │   ├── types.ts           # Scenario, FireSpec, InvariantSpec, RunReport…
│   │   ├── http.ts            # concurrent firing (fetch, per-request timing)
│   │   ├── invariants.ts      # exact-count / at-most / monotonic / uniqueness
│   │   ├── runner.ts          # setup → fire → verify → report + fixture spawn
│   │   └── index.ts
│   ├── md.ts                  # escape-first markdown → HTML (no deps)
│   ├── cli/index.ts           # commander: run | scenarios | demo
│   ├── server/index.ts        # Express :3104 + fixture child management
│   └── ui/                    # vanilla HTML/CSS/JS SPA (no build step)
├── fixtures/demo-races/
│   ├── server.ts              # Express :3113 with planted race bugs
│   └── scenarios/demo.json    # declarative demo suite
└── docs/DOCS.md
```

Flow:

```
CLI ─┬─► ensureFixture (spawn fixture if baseUrl unreachable)
     └─► runner ─► per scenario: setup → fire(×N) → verify → invariant
                       │
                       └─► RunReport ─► stdout (human) / --json (machine)

UI  ─┬─► GET /api/scenarios, GET /api/fixture/status
     ├─► POST /api/run ─► same runner ─► RunReport ─► result cards + timelines
     └─► GET /api/docs ─► this file, rendered by src/md.ts
```

## Quickstart

Requires Bun (or Node ≥ 23.6 for running TS children).

```bash
bun install
bun run demo          # spawns fixture, runs the demo suite, prints, exits 0
```

Web UI:

```bash
bun run dev:fixture   # or let the server spawn it on demand
bun run dev           # RaceBench server on http://localhost:3104
```

Open <http://localhost:3104> — the server boots the fixture and runs the full
suite once so the Results tab is populated immediately.

## CLI reference

```
racebench run --config <path|'demo'> [--scenario <name-substring>...]
              [--json] [--base-url <url>]
racebench scenarios [configPath]
racebench demo
```

- `run` — resolve `demo` to the bundled suite; if `baseUrl` is unreachable,
  spawn the fixture child (`process.execPath + fixtures/demo-races/server.ts`),
  wait up to 5 s for readiness, run, then kill the child **only if we spawned
  it**. Exit codes: `0` no failures, `1` any fail/error, `2` usage error.
- `scenarios` — list names + invariant one-liners.
- `demo` — spawn fixture → run full suite → print → kill fixture. Exit `0`
  when the report matches `src/engine/demo-golden.ts` (`4 pass · 4 fail` with
  per-scenario verdicts); exit `1` on golden mismatch; exit `2` on setup errors.

## HTTP API reference

Base: `http://localhost:3104` (override with `PORT`). All responses are JSON,
`cache-control: no-store`.

| Endpoint                | Method | Purpose                                                        |
| ----------------------- | ------ | -------------------------------------------------------------- |
| `/api/health`           | GET    | `{ok, name, version, uptimeSec, fixtureRunning}`               |
| `/api/scenarios`        | GET    | Suite metadata: names, fire specs, invariant one-liners.       |
| `/api/run`              | POST   | `{scenarios?: string[], suite?, suitePath?, baseUrl?}` — run a subset of the bundled suite, or a full custom suite / suite file / overridden base URL. Returns `RunReport`; caches it as the last report. Invalid input → 400 with an actionable message. |
| `/api/report`           | GET    | Last `RunReport` (null before the first run).                  |
| `/api/suite`            | GET    | Raw bundled demo suite — used to prefill the UI suite editor.  |
| `/api/history`          | GET    | Last 8 runs, newest first (`{entries: [{id, at, target, summary, report}]}`). |
| `/api/export`           | GET    | `?format=json\|md` — download the last report as an attachment. |
| `/api/fixture/status`   | GET    | `{running, pid, port: 3113}`                                   |
| `/api/fixture/start`    | POST   | Spawn the bundled fixture if not already up.                   |
| `/api/fixture/stop`     | POST   | Kill the server-managed fixture child.                         |
| `/api/docs`             | GET    | `{markdown, html}` — these docs.                               |

On boot the server ensures the fixture is running and executes the full suite
once (non-fatal on error) so `/api/report` is warm.

## UI guide

Three tabs, vanilla JS, zero frameworks:

- **Scenarios** — fixture status pill with Start/Stop, one card per scenario
  (fire spec in mono, invariant line), a `Run` button per card and `Run all`.
- **Results** — per-scenario cards: PASS/FAIL/ERROR badge, evidence line
  (`expected 50 → actual 1 · 49 lost updates`), diagnosis paragraph, and a
  **request timeline**: one tiny bar per request, x-position scaled to dispatch
  offset, green for 2xx, red for non-2xx, hover for `#index · status · ms`.
- **Docs** — this file rendered through the escape-first markdown renderer.

## CLI ⇄ UI parity

| Capability            | CLI                                   | UI                              |
| --------------------- | ------------------------------------- | ------------------------------- |
| Run full suite        | `racebench run --config demo`         | `Run all` button                |
| Run subset            | `--scenario <substring>`              | per-card `Run` button           |
| Full report           | `--json`                              | Results tab (cards + timelines) |
| Scenario inventory    | `racebench scenarios`                 | Scenarios tab                   |
| Fixture lifecycle     | auto-spawn/kill                       | Start/Stop pills                |
| Docs                  | `docs/DOCS.md`                        | Docs tab (same source)          |

Both surfaces consume the same `RunReport` from the same runner. If you can do
it in the UI, the CLI can do it, and vice versa.

## How it helps engineers

1. **Protect payment/stock endpoints before launch.** Wire a suite against
   staging, run it in a pre-launch checklist; an `at-most` invariant on
   `POST /coupons/redeem` catches double-submit oversells before customers do.
2. **CI regression gate.** Run `racebench run --config suites/payments.json`
   against a scratch deployment; exit code `1` fails the build when a refactor
   introduces a lost-update bug. (`--fail-on-fail` is the default for `run`.)
3. **Compare ORM transaction strategies.** Point two suites — one at the raw
   read-modify-write handler, one at the `UPDATE ... WHERE stock > 0` version —
   and keep the timing/lost-update evidence as the before/after diff.

## Writing scenarios for your API

```json
{
  "name": "payments-suite",
  "baseUrl": "http://127.0.0.1:4000",
  "scenarios": [
    {
      "name": "wallet: parallel credits are not lost",
      "setup": [{ "method": "POST", "path": "/test/reset" }],
      "fire": { "count": 50, "request": { "method": "POST", "path": "/wallet/credit", "body": { "amount": 1 } } },
      "verify": { "request": { "method": "GET", "path": "/wallet" }, "field": "balance" },
      "invariant": { "kind": "exact-count", "expectedSource": "success-count" }
    },
    {
      "name": "orders: ids are unique under parallel creates",
      "setup": [{ "method": "POST", "path": "/test/reset" }],
      "fire": { "count": 25, "request": { "method": "POST", "path": "/orders", "body": {} } },
      "invariant": { "kind": "uniqueness", "of": "body.orderId" }
    }
  ]
}
```

Tips: always `setup`-reset state so runs are independent; make the fire request
idempotency-sensitive on purpose (that is the point); prefer `exact-count` with
`success-count` so "all requests 2xx ⇒ all updates survived" is the property —
it fails loudly the moment the handler loses updates.

## Limitations & roadmap

- **Demo ≠ production DB safety.** The golden demo runs against
  `fixtures/demo-races/server.ts`: a single-process, in-memory Express app on
  port 3113. Passing the demo proves RaceBench correctly evaluates invariants
  and surfaces handler-level races (read-modify-write, check-then-act, duplicate
  minting, monotonic rollback). It does **not** prove your API is safe under
  Postgres transactions, row-level locks, unique constraints, or multi-instance
  load — point scenarios at staging with real persistence for that.
- **What the golden demo covers**

  | Invariant kind | Demo scenarios |
  | -------------- | -------------- |
  | `exact-count`  | Counter lost updates vs atomic increments |
  | `at-most`      | Coupon oversell vs atomic reserve |
  | `uniqueness`   | Parallel code mint (RB-003) vs sync mint |
  | `monotonic`    | Back-to-back runs of the same scenario name: high watermark, then reset regression |

  Golden summary: **4 pass · 4 fail** — verified by `racebench demo` /
  `npm run demo` against `demo-golden.ts`.
- Distributed backends (multi-instance DBs, queues) are the obvious next
  frontier: the roadmap adds a `distributed` fixture mode with an external
  Postgres/Redis backing store.
- `monotonic` is MVP-grade: a single verify passes with the value recorded;
  cross-process memory comes with a persistent report store.
- OpenAPI auto-scenario generation (derive exact-count/uniqueness scenarios
  from your spec) is planned.
- JUnit export for native CI test reporting is planned.
- `verify` follows only one request; multi-step verification chains are future
  work.

## FAQ

**Why does the demo exit 0 when 4 scenarios fail?**
Because the demo *plants* those bugs. `4 pass · 4 fail` is the golden outcome
(all four invariant kinds exercised). `racebench demo` exits `1` if counts or
per-scenario verdicts drift. `racebench run` exits `1` on real failures against
your API.

**Does it work against any framework?**
Anything that answers HTTP: Express, Fastify, Rails, Go, Laravel. RaceBench
only speaks JSON over HTTP.

**Why 2xx vs non-2xx matters so much?**
`at-most` counts successes; a 409 "sold out" is a *correct* rejection, not a
failure of your invariant — it just doesn't increment the success counter.

**Is the report deterministic?**
Scenario execution order is suite order. Request interleaving inside a fire
batch is inherently concurrent — that non-determinism is exactly what we are
measuring, which is why the demo bugs are engineered to be direction-stable.

## Contributing

Issues and PRs welcome. Keep the design system tokens in `src/ui/styles.css`
exact, keep `src/md.ts` escape-first, and never make the golden demo
direction-flip: it must always report **4 pass · 4 fail** with the verdicts in
`src/engine/demo-golden.ts`.

## License

MIT — see `LICENSE`. Copyright (c) 2026 Anik Paul.

## Race any API from the UI

The Scenarios tab has a **Race any API** card:

1. Set the target **base URL** (local port or any reachable API).
2. Edit the **scenario suite JSON** (prefilled with the bundled demo suite — keep the shape:
   `setup[]` → `fire{count, request}` → `verify{request, field}` → `invariant{kind, …}`).
3. Press **▶ Run suite** — the worker-pool burst runner fires the parallel requests and evaluates
   your invariants (exact-count / at-most / monotonic / uniqueness). **Reset to demo** restores the
   bundled suite.

- API: `POST /api/run` accepts a full `suite`, a `suitePath` (suite JSON on disk), and/or a
  `baseUrl` override, plus the existing `scenarios` subset filter. Invalid input → 400 with an actionable message. `GET /api/suite` returns the raw bundled suite for editor prefill.
- CLI parity: `racebench run --config /path/to/suite.json --base-url http://host:port` runs the same engine.

## Pro features

### Latency percentiles

Every fired request's duration is now aggregated into `min / p50 / p95 / max` latency stats:

- Per scenario: `results[].latency` in the JSON report, printed by the CLI under each
  scenario (`latency min 2ms · p50 4ms · p95 9ms · max 21ms`) and shown on every result
  card in the UI.
- Per run: `stats.latency` over ALL fired requests, shown in the results summary strip
  (`p50/p95`) and the CLI summary line.

This turns RaceBench from a correctness prover into a true bench: you can see not only
*whether* the invariant held under N parallel requests, but *how much* latency the
contention added.

### Run history

Every run — boot suite, scenario subset or custom suite — is recorded in an in-memory
ring buffer (last 8). The Scenarios tab's **Recent runs** card lists them (target, time,
pass/fail summary); clicking an entry reopens that report in the Results tab.

- API: `GET /api/history` → `{ entries: [{ id, at, target, summary, report }] }` (newest first).

### Report export

Download the current report from the Results tab:

- `⬇ JSON` → `racebench-report.json` (full machine-readable report incl. per-request timelines).
- `⬇ MD` → `racebench-report.md` (GitHub-ready Markdown: summary, latency, per-scenario verdicts).
- API: `GET /api/export?format=json` or `GET /api/export?format=md`
  (served with `Content-Disposition: attachment`).

### CLI addition

```bash
racebench run --config demo --out report.json   # write the full JSON report to a file
```
