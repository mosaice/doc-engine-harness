import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export interface LoreViolation {
  readonly file: string;
  readonly line: number;
  readonly rule: "no-internal-lore" | "no-e2e-wait-for-timeout";
  readonly match: string;
  readonly lineText: string;
}

export interface LoreCheckResult {
  readonly ok: boolean;
  readonly scannedFiles: number;
  readonly violations: readonly LoreViolation[];
  readonly durationMs: number;
}

const INTERNAL_LORE_PATTERN =
  /770\s*条|700\s*用例|5,?730\s*例|故障复盘|实战工单|复盘库|复盘域|案例\s*[0-9]{1,2}|领域\s*0[0-9]|Blog\s*#?91/;

const E2E_FLAKE_SLEEP_PATTERN = /\bwaitForTimeout\s*\(/;

const DEFAULT_SCAN_TARGETS = [
  "README.md",
  "AGENTS.md",
  "docs",
  "src",
  "host",
  "workbench",
  "spec",
  "tests",
  "e2e",
] as const;

const TEXT_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".md",
  ".mdx",
  ".css",
  ".html",
  ".txt",
  ".yml",
  ".yaml",
]);

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "test-results",
  "playwright-report",
  ".stryker-tmp",
  "reports",
]);

function normalizeRelPath(rootDir: string, absPath: string): string {
  return path.relative(rootDir, absPath).split(path.sep).join("/");
}

function isTextFile(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return TEXT_EXTENSIONS.has(ext);
}

function collectFiles(rootDir: string, targets: readonly string[]): string[] {
  const collected: string[] = [];

  const visit = (absPath: string): void => {
    if (!fs.existsSync(absPath)) return;
    const stat = fs.statSync(absPath);
    if (stat.isDirectory()) {
      const base = path.basename(absPath);
      if (SKIP_DIRS.has(base)) return;
      const entries = fs.readdirSync(absPath, { withFileTypes: true });
      for (const entry of entries) {
        visit(path.join(absPath, entry.name));
      }
      return;
    }
    if (!stat.isFile()) return;
    const rel = normalizeRelPath(rootDir, absPath);
    if (rel === "scripts/check-no-lore.ts") return;
    if (isTextFile(absPath)) {
      collected.push(absPath);
    }
  };

  for (const target of targets) {
    visit(path.resolve(rootDir, target));
  }

  collected.sort();
  return collected;
}

export function runLoreAndFlakeCheck(
  rootDir: string,
  targets: readonly string[] = DEFAULT_SCAN_TARGETS,
): LoreCheckResult {
  const startMs = performance.now();
  const files = collectFiles(rootDir, targets);
  const violations: LoreViolation[] = [];

  for (const absPath of files) {
    const relPath = normalizeRelPath(rootDir, absPath);
    const isE2eFile = relPath.startsWith("e2e/") || relPath === "playwright.config.ts";
    const content = fs.readFileSync(absPath, "utf8");
    const lines = content.split(/\r?\n/);

    for (let i = 0; i < lines.length; i += 1) {
      const lineText = lines[i] ?? "";
      const loreMatch = INTERNAL_LORE_PATTERN.exec(lineText);
      if (loreMatch) {
        violations.push({
          file: relPath,
          line: i + 1,
          rule: "no-internal-lore",
          match: loreMatch[0],
          lineText: lineText.trim().slice(0, 160),
        });
      }
      if (isE2eFile) {
        const sleepMatch = E2E_FLAKE_SLEEP_PATTERN.exec(lineText);
        if (sleepMatch) {
          violations.push({
            file: relPath,
            line: i + 1,
            rule: "no-e2e-wait-for-timeout",
            match: sleepMatch[0],
            lineText: lineText.trim().slice(0, 160),
          });
        }
      }
    }
  }

  const durationMs = Math.round((performance.now() - startMs) * 100) / 100;
  return {
    ok: violations.length === 0,
    scannedFiles: files.length,
    violations,
    durationMs,
  };
}

function main(): void {
  const cliTargets = process.argv.slice(2);
  const rootDir = process.cwd();
  const result = runLoreAndFlakeCheck(
    rootDir,
    cliTargets.length > 0 ? cliTargets : DEFAULT_SCAN_TARGETS,
  );

  if (!result.ok) {
    console.error(
      `FAIL [check-no-lore]: Found ${result.violations.length} violation(s) across ${result.scannedFiles} file(s) (${result.durationMs}ms):`,
    );
    for (const v of result.violations) {
      console.error(`  ${v.file}:${v.line} [${v.rule}] matched "${v.match}" -> ${v.lineText}`);
    }
    process.exit(1);
  }

  console.log(
    `OK [check-no-lore]: Scanned ${result.scannedFiles} file(s) in ${result.durationMs}ms — 0 lore/flake violations.`,
  );
}

const isDirectRun =
  typeof process.argv[1] === "string" &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  main();
}
