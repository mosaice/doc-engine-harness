import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

type Tier = "fast" | "full" | "deep";

const REQUIRED_DOCS = [
  "AGENTS.md",
  "README.md",
  "docs/01-nine-layer-architecture.md",
  "docs/02-capability-ownership-matrix.md",
  "docs/03-adr-catalog.md",
  "docs/04-adversarial-open-source-review.md",
  "docs/05-extension-and-harness-guide.md",
];

const HIGH_RISK_PREFIXES = [
  "src/l0-model/",
  "src/l5-step/",
  "src/l4-arbitration/",
  "src/l7-collab/",
  "src/l8-layout/",
  "spec/",
  "scripts/",
  ".dependency-cruiser.cjs",
  "AGENTS.md",
];

function runStep(
  label: string,
  cmd: string,
  args: string[],
  envOverrides?: Record<string, string>,
): void {
  console.log(`\n==> [${label}] ${cmd} ${args.join(" ")}`);
  const res = spawnSync(cmd, args, {
    stdio: "inherit",
    env: { ...process.env, ...envOverrides },
  });
  if (res.status !== 0) {
    console.error(`FAIL: [${label}] exited with code ${res.status ?? 1}`);
    process.exit(res.status ?? 1);
  }
}

function hasCommand(bin: string): boolean {
  const pathDirs = (process.env.PATH ?? "").split(path.delimiter);
  return pathDirs.some((dir) => dir.length > 0 && fs.existsSync(path.join(dir, bin)));
}

function getChangedFiles(fromRef?: string): string[] {
  const args = fromRef ? ["diff", "--name-only", `${fromRef}...HEAD`] : ["status", "--porcelain"];
  const res = spawnSync("git", args, { encoding: "utf8" });
  if (res.status !== 0 || !res.stdout) return [];
  return res.stdout
    .split("\n")
    .map((line) => {
      const raw = fromRef ? line.trim() : line.slice(3).trim();
      const arrowIdx = raw.indexOf(" -> ");
      return arrowIdx !== -1 ? raw.slice(arrowIdx + 4).trim() : raw;
    })
    .filter(Boolean);
}

function detectTier(changed: string[]): Tier {
  if (changed.length === 0) return "full";
  if (changed.every((f) => f.endsWith(".md") && f !== "AGENTS.md")) return "fast";
  if (changed.some((f) => HIGH_RISK_PREFIXES.some((p) => f === p || f.startsWith(p)))) {
    return "deep";
  }
  return "full";
}

function verifyDocsAndAgentsBudget(rootDir: string): void {
  const agentsPath = path.join(rootDir, "AGENTS.md");
  if (!fs.existsSync(agentsPath)) {
    console.error("FAIL: AGENTS.md is missing.");
    process.exit(1);
  }
  const lineCount = fs.readFileSync(agentsPath, "utf8").split("\n").length;
  if (lineCount > 85) {
    console.error(`FAIL: AGENTS.md has ${lineCount} lines (Progressive Disclosure limit: <= 85).`);
    process.exit(1);
  }
  for (const doc of REQUIRED_DOCS) {
    if (!fs.existsSync(path.join(rootDir, doc))) {
      console.error(`FAIL: Required architecture asset '${doc}' is missing.`);
      process.exit(1);
    }
  }
}

function checkCapabilityTests(changed: string[]): void {
  const touchedCapability = changed.filter(
    (f) => f.startsWith("src/") || f.startsWith("spec/") || f.startsWith("host/"),
  );
  const touchedTests = changed.filter((f) => f.startsWith("tests/"));
  if (touchedCapability.length > 0 && touchedTests.length === 0) {
    console.error(
      `FAIL [capability-test-gate]: Modified capability files (${touchedCapability.join(", ")}) without adding or updating any test in tests/.`,
    );
    process.exit(1);
  }
}

function runDvSemanticSelfCheck(rootDir: string): string {
  const requireDv = process.env.REQUIRE_DV === "1";
  if (!hasCommand("dv") || !hasCommand("scip-typescript")) {
    if (requireDv) {
      console.error("FAIL: REQUIRE_DV=1 set, but 'dv' or 'scip-typescript' is missing.");
      process.exit(3);
    }
    const msg = "UNVERIFIED (missing optional 'dv' or 'scip-typescript' binary on PATH)";
    console.warn(`WARN [dv-fork-scan]: ${msg}`);
    return msg;
  }
  const indexPath = path.join(rootDir, "index.scip");
  try {
    runStep("dv:scip-index", "scip-typescript", ["index", "--output", indexPath]);
    runStep("dv:scan", "dv", ["scan", "--index", indexPath]);
    runStep("dv:report", "dv", ["report"]);
    runStep("dv:ratchet", "node", [
      "scripts/check-dv-ratchet.ts",
      "--baseline",
      "scripts/dv-baseline.json",
    ]);
    return "PASSED";
  } finally {
    if (fs.existsSync(indexPath)) fs.unlinkSync(indexPath);
  }
}

function hasPlaywrightChromium(): boolean {
  const probe = spawnSync(
    process.execPath,
    [
      "-e",
      "import('node:fs').then(async (fs) => { const { chromium } = await import('@playwright/test'); process.exit(fs.existsSync(chromium.executablePath()) ? 0 : 1); }).catch(() => process.exit(1));",
    ],
    { stdio: "ignore" },
  );
  return probe.status === 0;
}

function runPlaywrightGate(
  tier: "full" | "deep",
  unverified: string[],
  forceFullE2e = false,
): void {
  if (process.env.SKIP_E2E === "1") {
    const msg = "UNVERIFIED (SKIP_E2E=1)";
    console.warn(`WARN [playwright-e2e]: ${msg}`);
    unverified.push(`playwright-e2e: ${msg}`);
    return;
  }
  if (!hasPlaywrightChromium()) {
    const msg = "UNVERIFIED (Playwright Chromium binary not installed)";
    console.warn(`WARN [playwright-e2e]: ${msg}`);
    unverified.push(`playwright-e2e: ${msg}`);
    return;
  }
  if (tier === "full" && !forceFullE2e) {
    runStep("playwright-smoke", "pnpm", [
      "exec",
      "playwright",
      "test",
      "--grep",
      "@smoke",
      "--retries=0",
    ]);
  } else {
    runStep("playwright-e2e", "pnpm", ["exec", "playwright", "test", "--retries=0"]);
  }
}

/**
 * Unverified checks (skipped Playwright, missing optional binaries, skipped Stryker) are NOT passes.
 * The gate must fail loudly instead of printing GATE PASSED with exit code 0.
 */
function failIfUnverifiedOrExit(unverified: readonly string[], tier: Tier): void {
  if (unverified.length === 0) return;
  console.error(`\nGATE FAILED (tier=${tier}): ${unverified.length} check(s) were not verified:`);
  for (const u of unverified) console.error(`  - ${u}`);
  process.exit(1);
}

function main(): void {
  const args = process.argv.slice(2);
  const forceIdx = args.indexOf("--force");
  const fromIdx = args.indexOf("--changed-from");
  const forceTier = forceIdx !== -1 ? (args[forceIdx + 1] as Tier | undefined) : undefined;
  const fromRef = fromIdx !== -1 ? args[fromIdx + 1] : undefined;
  const enforceCapCheck = args.includes("--check-capability-tests") || Boolean(fromRef);
  const forceFullE2e = args.includes("--full-e2e");

  const rootDir = process.cwd();
  const changed = getChangedFiles(fromRef);
  const tier: Tier = forceTier ?? detectTier(changed);
  const unverified: string[] = [];

  console.log(`=== doc-engine-harness gate | tier=${tier} ===`);

  // L0: Fast deterministic static & architectural checks
  verifyDocsAndAgentsBudget(rootDir);
  runStep("biome", "pnpm", [
    "exec",
    "biome",
    "check",
    "src",
    "tests",
    "scripts",
    "workbench",
    "host",
    "spec",
    "e2e",
  ]);
  runStep("typecheck", "pnpm", ["exec", "tsc", "--noEmit"]);
  runStep("depcruise-dag", "pnpm", [
    "exec",
    "depcruise",
    "src",
    "scripts",
    "workbench",
    "host",
    "--config",
    ".dependency-cruiser.cjs",
  ]);
  runStep("arch-ast-guard", "node", ["scripts/arch-ast-guard.ts"]);
  runStep("check-no-lore", "node", ["scripts/check-no-lore.ts"]);

  if (tier === "fast") {
    console.log("\nGATE PASSED (tier=fast)");
    return;
  }

  // L1: Contract, adversarial litmus, property/Oracle & DST simulation
  if (enforceCapCheck) {
    checkCapabilityTests(changed);
  }
  runStep(
    "unit+adversarial+dst",
    "pnpm",
    ["exec", "vitest", "run", "tests/unit", "tests/adversarial", "tests/property-dst"],
    tier === "deep" ? { DST_RUNS: "250" } : { DST_RUNS: "80" },
  );

  if (tier === "full") {
    runPlaywrightGate("full", unverified, forceFullE2e);
    failIfUnverifiedOrExit(unverified, "full");
    console.log("\nGATE PASSED (tier=full)");
    return;
  }

  // L2: Deep guardrail mutation self-tests, Stryker code mutation, Playwright E2E, & dv semantic fork scan
  runStep("guardrail-self-tests", "pnpm", ["exec", "vitest", "run", "tests/architecture"]);
  runPlaywrightGate("deep", unverified);

  if (process.env.SKIP_STRYKER === "1") {
    unverified.push("stryker-mutation: UNVERIFIED (SKIP_STRYKER=1)");
  } else {
    runStep("stryker-mutation", "pnpm", ["exec", "stryker", "run"]);
  }

  const dvStatus = runDvSemanticSelfCheck(rootDir);
  if (dvStatus.startsWith("UNVERIFIED")) {
    unverified.push(`dv-fork-scan: ${dvStatus}`);
  }

  console.log("\n=== GATE SUMMARY (tier=deep) ===");
  if (unverified.length > 0) {
    for (const u of unverified) console.log(`  - ${u}`);
  } else {
    console.log("  All checks verified and passed.");
  }
  failIfUnverifiedOrExit(unverified, "deep");
  console.log("\nGATE PASSED (tier=deep)");
}

main();
