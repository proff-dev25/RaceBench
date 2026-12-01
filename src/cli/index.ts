/**
 * RaceBench CLI — `racebench run | scenarios | demo`.
 * Exit codes: 0 = no failures, 1 = any fail/error, 2 = usage error.
 */
import { Command } from "commander";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { ChildProcess } from "node:child_process";
import {
  VERSION,
  bundledSuitePath,
  describeInvariant,
  ensureFixture,
  loadSuite,
  runSuite,
  verifyDemoGolden,
  type RunReport,
  type Suite,
} from "../engine/index";

const C = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  green: "\x1b[32m",
  red: "\x1b[31m",
  yellow: "\x1b[33m",
  rose: "\x1b[91m",
};

function paint(code: string, s: string): string {
  return process.stdout.isTTY && !process.env.NO_COLOR ? `${code}${s}${C.reset}` : s;
}

function resolveSuitePath(value: string): string {
  return value === "demo" ? bundledSuitePath() : resolve(value);
}

function loadSuiteOrExit(path: string): Suite {
  try {
    return loadSuite(path);
  } catch (err) {
    console.error(`✗ ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }
}

function printReport(report: RunReport): void {
  console.log("");
  for (const r of report.results) {
    const icon =
      r.status === "pass"
        ? paint(C.green, "✓ PASS")
        : r.status === "fail"
          ? paint(C.red, "✗ FAIL")
          : paint(C.yellow, "⚠ ERROR");
    console.log(`${icon}  ${paint(C.bold, r.scenario)}`);
    if (r.evidence) {
      console.log(`    ${r.status === "fail" ? paint(C.red, r.evidence) : paint(C.dim, r.evidence)}`);
    }
    if (r.finding) {
      console.log(`    ${paint(C.rose, "→ Diagnosis:")} ${r.finding.diagnosis}`);
    }
    if (r.verify && r.verify.value !== undefined) {
      console.log(paint(C.dim, `    verify ${r.verify.field ?? "(body)"} = ${JSON.stringify(r.verify.value)}`));
    }
    if (r.error) {
      console.log(`    ${paint(C.yellow, "→ " + r.error)}`);
    }
    if (r.latency) {
      console.log(
        paint(
          C.dim,
          `    latency min ${r.latency.min}ms · p50 ${r.latency.p50}ms · p95 ${r.latency.p95}ms · max ${r.latency.max}ms`,
        ),
      );
    }
  }
  const s = report.stats;
  console.log(
    `\n${paint(C.bold, `${s.pass} pass · ${s.fail} fail · ${s.error} error`)} · ${s.totalRequests} requests · ${(s.durationMs / 1000).toFixed(2)}s` +
      (s.latency ? paint(C.dim, ` · p50 ${s.latency.p50}ms · p95 ${s.latency.p95}ms`) : ""),
  );
}

const program = new Command();

program
  .name("racebench")
  .description("Fire N identical requests at your endpoint. Watch what survives.")
  .version(VERSION)
  .exitOverride();

program
  .command("run")
  .description("Run concurrency scenarios against a live API (spawns the bundled fixture if the baseUrl is unreachable)")
  .requiredOption("--config <path>", "scenario suite path, or 'demo' for the bundled suite")
  .option("--scenario <name...>", "only run scenarios whose name contains these substrings")
  .option("--json", "print the full JSON report instead of the human summary")
  .option("--out <file>", "write the full JSON report to this file (works with or without --json)")
  .option("--base-url <url>", "override the suite baseUrl")
  .action(async (opts: { config: string; scenario?: string[]; json?: boolean; out?: string; baseUrl?: string }) => {
    const suite = loadSuiteOrExit(resolveSuitePath(opts.config));
    const baseUrl = opts.baseUrl ?? suite.baseUrl;

    let child: ChildProcess | null = null;
    try {
      const handle = await ensureFixture(baseUrl);
      child = handle.child;
    } catch (err) {
      console.error(`✗ ${err instanceof Error ? err.message : String(err)}`);
      process.exit(2);
    }

    let report: RunReport;
    try {
      report = await runSuite(baseUrl, suite.scenarios, opts.scenario);
    } finally {
      if (child) child.kill("SIGTERM");
    }

    if (opts.out) {
      const outPath = resolve(opts.out);
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);
      console.error(paint(C.dim, `report written to ${outPath}`));
    }
    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      printReport(report);
    }
    process.exitCode = report.stats.fail > 0 || report.stats.error > 0 ? 1 : 0;
  });

program
  .command("scenarios")
  .description("list scenario names + invariant one-liners from a suite")
  .argument("[configPath]", "suite path or 'demo'", "demo")
  .action((configPath: string) => {
    const suite = loadSuiteOrExit(resolveSuitePath(configPath));
    console.log(`\n${paint(C.bold, suite.name)} — ${suite.baseUrl} · ${suite.scenarios.length} scenarios\n`);
    suite.scenarios.forEach((s, i) => {
      console.log(`  ${i + 1}. ${paint(C.bold, s.name)}`);
      console.log(
        paint(C.dim, `     fire ${s.fire.request.method} ${s.fire.request.path} × ${s.fire.count} parallel · ${describeInvariant(s)}`),
      );
    });
  });

program
  .command("demo")
  .description("run the bundled demo suite against the bundled race fixture (spawns + kills it); exit 0 on golden match, 1 on mismatch")
  .action(async () => {
    const suite = loadSuiteOrExit(bundledSuitePath());
    let child: ChildProcess | null = null;
    try {
      const handle = await ensureFixture(suite.baseUrl);
      child = handle.child;
    } catch (err) {
      console.error(`✗ demo could not run: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(2);
    }
    try {
      const report = await runSuite(suite.baseUrl, suite.scenarios);
      printReport(report);
      const golden = verifyDemoGolden(report);
      if (!golden.ok) {
        console.error(paint(C.red, `\n✗ demo golden mismatch: ${golden.reason}`));
        process.exit(1);
      }
      console.log(paint(C.bold, `\n${report.stats.pass} pass · ${report.stats.fail} fail (expected demo outcome)`));
      process.exit(0);
    } catch (err) {
      console.error(`✗ demo could not run: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(2);
    } finally {
      if (child) child.kill("SIGTERM");
    }
  });

try {
  await program.parseAsync(process.argv);
} catch (err) {
  const code = (err as { code?: string })?.code ?? "";
  if (code.startsWith("commander.")) {
    console.error((err as Error).message);
    process.exit(2);
  }
  console.error(err);
  process.exit(1);
}
