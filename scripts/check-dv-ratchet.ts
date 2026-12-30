import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export interface DvForkRecord {
  readonly cid: string;
  readonly key: string;
  readonly score: number;
  readonly size?: number;
  readonly layers: readonly string[];
  readonly members: readonly string[];
  readonly evidence?: string;
}

export interface DvReportJson {
  readonly forks: readonly DvForkRecord[];
}

export interface DvBaselineForkEntry {
  readonly key: string;
  readonly maxScore: number;
  readonly layers: readonly string[];
  readonly members: readonly string[];
  readonly note: string;
}

export interface DvBaselineConfig {
  readonly version: 1;
  readonly highScoreThreshold: number;
  readonly scoreTolerance: number;
  readonly minTotalForks: number;
  readonly maxProductionForks: number;
  readonly maxHighRiskProductionForks: number;
  readonly maxSamenameProductionForks: number;
  readonly allowedHighRiskForks: readonly DvBaselineForkEntry[];
}

export interface DvRatchetViolation {
  readonly rule:
    | "empty-or-corrupt-report"
    | "production-fork-count-regression"
    | "high-risk-fork-count-regression"
    | "samename-fork-count-regression"
    | "unbaselined-high-risk-fork"
    | "high-risk-score-regression";
  readonly message: string;
}

export interface DvRatchetSummary {
  readonly ok: boolean;
  readonly totalForks: number;
  readonly productionForks: number;
  readonly highRiskProductionForks: number;
  readonly samenameProductionForks: number;
  readonly violations: readonly DvRatchetViolation[];
  readonly tightenHints: readonly string[];
}

const PRODUCTION_PREFIX_RE = /^(src|host|workbench)\//;
const MEMBER_LINE_RANGE_RE = /^([^:]+):\d+-\d+:(.+)$/;

export function isProductionMember(member: string): boolean {
  return PRODUCTION_PREFIX_RE.test(member.trim());
}

/**
 * Strips volatile line numbers from a `dv` member string (`path:start-end:symbol` -> `path::symbol`)
 * so the baseline ratchet survives line edits while still blocking new symbols or files.
 */
export function normalizeMemberSignature(member: string): string {
  const trimmed = member.trim();
  const match = MEMBER_LINE_RANGE_RE.exec(trimmed);
  if (match?.[1] && match[2]) {
    return `${match[1]}::${match[2]}`;
  }
  return trimmed;
}

export function canonicalMemberSetKey(members: readonly string[]): string {
  return [...new Set(members.map(normalizeMemberSignature))].sort().join("|");
}

function isProductionFork(fork: DvForkRecord): boolean {
  return fork.members.filter(isProductionMember).length >= 2;
}

function isHighRiskFork(fork: DvForkRecord, threshold: number): boolean {
  return fork.score >= threshold || fork.layers.includes("samename");
}

export function evaluateDvRatchet(
  report: DvReportJson,
  baseline: DvBaselineConfig,
): DvRatchetSummary {
  const violations: DvRatchetViolation[] = [];
  const tightenHints: string[] = [];

  if (!Array.isArray(report.forks) || report.forks.length < baseline.minTotalForks) {
    violations.push({
      rule: "empty-or-corrupt-report",
      message: `dv report returned ${Array.isArray(report.forks) ? report.forks.length : "non-array"} fork(s), below minTotalForks=${baseline.minTotalForks}. Check scip-typescript index generation.`,
    });
    return {
      ok: false,
      totalForks: Array.isArray(report.forks) ? report.forks.length : 0,
      productionForks: 0,
      highRiskProductionForks: 0,
      samenameProductionForks: 0,
      violations,
      tightenHints,
    };
  }

  const productionForks = report.forks.filter(isProductionFork);
  const highRiskForks = productionForks.filter((f) =>
    isHighRiskFork(f, baseline.highScoreThreshold),
  );
  const samenameForks = productionForks.filter((f) => f.layers.includes("samename"));

  if (productionForks.length > baseline.maxProductionForks) {
    violations.push({
      rule: "production-fork-count-regression",
      message: `Production fork count regressed: ${productionForks.length} > baseline max ${baseline.maxProductionForks}. Consolidate duplicated logic or review new forks.`,
    });
  } else if (productionForks.length < baseline.maxProductionForks) {
    tightenHints.push(
      `maxProductionForks can be tightened from ${baseline.maxProductionForks} to ${productionForks.length}`,
    );
  }

  if (highRiskForks.length > baseline.maxHighRiskProductionForks) {
    violations.push({
      rule: "high-risk-fork-count-regression",
      message: `High-risk production fork count (score >= ${baseline.highScoreThreshold} or samename) regressed: ${highRiskForks.length} > baseline max ${baseline.maxHighRiskProductionForks}.`,
    });
  } else if (highRiskForks.length < baseline.maxHighRiskProductionForks) {
    tightenHints.push(
      `maxHighRiskProductionForks can be tightened from ${baseline.maxHighRiskProductionForks} to ${highRiskForks.length}`,
    );
  }

  if (samenameForks.length > baseline.maxSamenameProductionForks) {
    violations.push({
      rule: "samename-fork-count-regression",
      message: `Production samename fork count regressed: ${samenameForks.length} > baseline max ${baseline.maxSamenameProductionForks}.`,
    });
  } else if (samenameForks.length < baseline.maxSamenameProductionForks) {
    tightenHints.push(
      `maxSamenameProductionForks can be tightened from ${baseline.maxSamenameProductionForks} to ${samenameForks.length}`,
    );
  }

  const byKey = new Map<string, DvBaselineForkEntry>();
  const byMemberSet = new Map<string, DvBaselineForkEntry>();
  for (const entry of baseline.allowedHighRiskForks) {
    byKey.set(entry.key, entry);
    byMemberSet.set(canonicalMemberSetKey(entry.members.filter(isProductionMember)), entry);
  }

  for (const fork of highRiskForks) {
    const prodMembers = fork.members.filter(isProductionMember);
    const memberSig = canonicalMemberSetKey(prodMembers);
    const matched = byKey.get(fork.key) ?? byMemberSet.get(memberSig);
    if (!matched) {
      violations.push({
        rule: "unbaselined-high-risk-fork",
        message: `New high-risk production clone detected [${fork.cid} key=${fork.key} score=${fork.score.toFixed(4)} layers=${fork.layers.join(",")}]: ${prodMembers.join(", ")}`,
      });
      continue;
    }

    // Even if `key` matched, verify no new production clone members were added to the group.
    const matchedSig = canonicalMemberSetKey(matched.members.filter(isProductionMember));
    if (memberSig !== matchedSig) {
      violations.push({
        rule: "unbaselined-high-risk-fork",
        message: `High-risk fork [${fork.cid} key=${fork.key}] production member set changed vs baseline: got [${memberSig}] vs baseline [${matchedSig}]`,
      });
      continue;
    }

    const maxAllowedScore =
      Math.round((matched.maxScore + baseline.scoreTolerance) * 10000) / 10000;
    if (fork.score > maxAllowedScore) {
      violations.push({
        rule: "high-risk-score-regression",
        message: `High-risk fork [${fork.cid} key=${fork.key}] similarity score regressed: ${fork.score.toFixed(4)} > allowed ${maxAllowedScore.toFixed(4)}`,
      });
    }
  }

  return {
    ok: violations.length === 0,
    totalForks: report.forks.length,
    productionForks: productionForks.length,
    highRiskProductionForks: highRiskForks.length,
    samenameProductionForks: samenameForks.length,
    violations,
    tightenHints,
  };
}

function readJsonReport(reportPath?: string): DvReportJson {
  if (reportPath) {
    const raw = fs.readFileSync(reportPath, "utf8");
    return JSON.parse(raw) as DvReportJson;
  }
  const res = spawnSync("dv", ["report", "--format", "json"], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (res.error || res.status !== 0) {
    const detail = res.error ? res.error.message : res.stderr || `exit ${res.status ?? 1}`;
    throw new Error(`dv report --format json failed: ${detail}`);
  }
  return JSON.parse(res.stdout) as DvReportJson;
}

export function parseFlagValue(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  const val = args[idx + 1];
  if (!val || val.startsWith("--")) {
    throw new Error(`Missing required value after ${flag}`);
  }
  return val;
}

function runCli(): void {
  const args = process.argv.slice(2);
  const reportPath = parseFlagValue(args, "--report");
  const baselineArg = parseFlagValue(args, "--baseline");
  const baselinePath = path.resolve(process.cwd(), baselineArg ?? "scripts/dv-baseline.json");

  const baseline = JSON.parse(fs.readFileSync(baselinePath, "utf8")) as DvBaselineConfig;
  const report = readJsonReport(reportPath);
  const summary = evaluateDvRatchet(report, baseline);

  console.log(
    `[dv-ratchet] total=${summary.totalForks} production=${summary.productionForks}/${baseline.maxProductionForks} highRisk=${summary.highRiskProductionForks}/${baseline.maxHighRiskProductionForks} samename=${summary.samenameProductionForks}/${baseline.maxSamenameProductionForks}`,
  );

  if (summary.tightenHints.length > 0) {
    console.log("TIP [dv-ratchet] Baseline improved; you can tighten scripts/dv-baseline.json:");
    for (const hint of summary.tightenHints) {
      console.log(`  - ${hint}`);
    }
  }

  if (!summary.ok) {
    console.error(`FAIL [dv-ratchet]: ${summary.violations.length} violation(s) detected:`);
    for (const v of summary.violations) {
      console.error(`  [${v.rule}] ${v.message}`);
    }
    process.exit(1);
  }

  console.log("OK [dv-ratchet]: Semantic clone baseline ratchet passed.");
}

const invokedDirectly =
  typeof process.argv[1] === "string" &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (invokedDirectly) {
  runCli();
}
