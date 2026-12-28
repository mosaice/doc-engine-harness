import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runArchAstGuard } from "../../scripts/arch-ast-guard.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const DEPCRUISE_BIN = path.join(REPO_ROOT, "node_modules/.bin/depcruise");

function copyProjectSnapshotToTemp(): string {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "harness-mut-"));
  const dirs = ["src", "host", "workbench", "spec", "scripts"];
  for (const dir of dirs) {
    fs.cpSync(path.join(REPO_ROOT, dir), path.join(tmpDir, dir), { recursive: true });
  }
  const files = ["tsconfig.json", ".dependency-cruiser.cjs", "package.json"];
  for (const file of files) {
    fs.copyFileSync(path.join(REPO_ROOT, file), path.join(tmpDir, file));
  }
  fs.symlinkSync(path.join(REPO_ROOT, "node_modules"), path.join(tmpDir, "node_modules"), "dir");
  return tmpDir;
}

function withMutatedWorkspace(mutate: (tmpDir: string) => void): void {
  const tmpDir = copyProjectSnapshotToTemp();
  try {
    mutate(tmpDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function appendToFile(tmpDir: string, relPath: string, snippet: string): void {
  const fullPath = path.join(tmpDir, relPath);
  const current = fs.readFileSync(fullPath, "utf8");
  fs.writeFileSync(fullPath, `${current}\n${snippet}\n`, "utf8");
}

function runDepcruise(tmpDir: string): { status: number; output: string } {
  try {
    const stdout = execFileSync(
      DEPCRUISE_BIN,
      ["src", "host", "--config", ".dependency-cruiser.cjs", "--output-type", "err"],
      {
        cwd: tmpDir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    return { status: 0, output: stdout };
  } catch (err) {
    const e = err as { status?: number | null; stdout?: string; stderr?: string };
    return {
      status: e.status ?? 1,
      output: `${e.stdout ?? ""}\n${e.stderr ?? ""}`,
    };
  }
}

describe("Architectural Guardrail Mutation Self-Tests (ADR-12)", () => {
  it("baseline snapshot passes both depcruise DAG and AST guard with 0 violations", () => {
    withMutatedWorkspace((tmpDir) => {
      const astViolations = runArchAstGuard(tmpDir);
      expect(astViolations).toEqual([]);

      const dep = runDepcruise(tmpDir);
      expect(dep.status).toBe(0);
    });
  });

  it("1. catches l6-history-no-business-rules when l6-history imports l4-arbitration", () => {
    withMutatedWorkspace((tmpDir) => {
      appendToFile(
        tmpDir,
        "src/l6-history/index.ts",
        'import { sealTransaction } from "../l4-arbitration/index.ts";\nexport const _mutL6 = sealTransaction;',
      );
      const dep = runDepcruise(tmpDir);
      expect(dep.status).not.toBe(0);
      expect(dep.output).toContain("l6-history-no-business-rules");
    });
  });

  it("2. catches l7-collab-no-business-rules when l7-collab imports l3-commands", () => {
    withMutatedWorkspace((tmpDir) => {
      appendToFile(
        tmpDir,
        "src/l7-collab/index.ts",
        'import { executeCommand } from "../l3-commands/index.ts";\nexport const _mutL7 = executeCommand;',
      );
      const dep = runDepcruise(tmpDir);
      expect(dep.status).not.toBe(0);
      expect(dep.output).toContain("l7-collab-no-business-rules");
    });
  });

  it("3. catches l9-view-no-model-or-rule-usurpation when l9-view imports l0-model", () => {
    withMutatedWorkspace((tmpDir) => {
      appendToFile(
        tmpDir,
        "src/l9-view/index.ts",
        'import { createDocument } from "../l0-model/index.ts";\nexport const _mutL9 = createDocument;',
      );
      const dep = runDepcruise(tmpDir);
      expect(dep.status).not.toBe(0);
      expect(dep.output).toContain("l9-view-no-model-or-rule-usurpation");
    });
  });

  it("4. catches l5-step-hourglass-waist when l5-step imports l2-selection", () => {
    withMutatedWorkspace((tmpDir) => {
      appendToFile(
        tmpDir,
        "src/l5-step/index.ts",
        'import { commitSelectionWrite } from "../l2-selection/index.ts";\nexport const _mutL5 = commitSelectionWrite;',
      );
      const dep = runDepcruise(tmpDir);
      expect(dep.status).not.toBe(0);
      expect(dep.output).toContain("l5-step-hourglass-waist");
    });
  });

  it("5. catches G-L9-NO-DOMAIN-BRANCH when l9-view branches on sectionProps", () => {
    withMutatedWorkspace((tmpDir) => {
      appendToFile(
        tmpDir,
        "src/l9-view/index.ts",
        "export function badUi(x: { sectionProps?: unknown }) { if (x.sectionProps) return 1; return 0; }",
      );
      const violations = runArchAstGuard(tmpDir);
      expect(violations.some((v) => v.rule === "G-L9-NO-DOMAIN-BRANCH")).toBe(true);
    });
  });

  it("6. catches G-NO-DOUBLE-CAST when src/l2-selection uses `as unknown as`", () => {
    withMutatedWorkspace((tmpDir) => {
      appendToFile(
        tmpDir,
        "src/l2-selection/index.ts",
        "export const forged = {} as unknown as string;",
      );
      const violations = runArchAstGuard(tmpDir);
      expect(violations.some((v) => v.rule === "G-NO-DOUBLE-CAST")).toBe(true);
    });
  });

  it("7. catches G-SINGLE-SPEC-SOURCE when src/l3-commands hardcodes element kind array", () => {
    withMutatedWorkspace((tmpDir) => {
      appendToFile(
        tmpDir,
        "src/l3-commands/commands.ts",
        'export const dup = ["paragraph", "table", "page_number"];',
      );
      const violations = runArchAstGuard(tmpDir);
      expect(violations.some((v) => v.rule === "G-SINGLE-SPEC-SOURCE")).toBe(true);
    });
  });

  it("8. catches G-L0-L8-PLATFORM-PURITY and G-NO-SUPPRESSION in src/l0-model/tree.ts", () => {
    withMutatedWorkspace((tmpDir) => {
      appendToFile(
        tmpDir,
        "src/l0-model/tree.ts",
        "// @ts-ignore\nexport const w = typeof window;",
      );
      const violations = runArchAstGuard(tmpDir);
      expect(violations.some((v) => v.rule === "G-L0-L8-PLATFORM-PURITY")).toBe(true);
      expect(violations.some((v) => v.rule === "G-NO-SUPPRESSION")).toBe(true);
    });
  });

  it("9. catches G-SOLE-WP-ANCHOR-CONSTRUCTOR outside ooxml-vml-anticorruption.ts while allowing sole constructor", () => {
    withMutatedWorkspace((tmpDir) => {
      const baselineViolations = runArchAstGuard(tmpDir);
      expect(baselineViolations.filter((v) => v.rule === "G-SOLE-WP-ANCHOR-CONSTRUCTOR")).toEqual(
        [],
      );

      // String literal injection
      appendToFile(
        tmpDir,
        "src/l3-commands/commands.ts",
        'export const rogueAnchorStr = "<wp:anchor distT=\\"0\\"></wp:anchor>";',
      );
      // NoSubstitutionTemplateLiteral injection
      appendToFile(
        tmpDir,
        "src/l3-commands/commands.ts",
        'export const rogueAnchorNoSub = `<wp:anchor distT="0"></wp:anchor>`;',
      );
      // TemplateExpression injection
      appendToFile(
        tmpDir,
        "src/l3-commands/commands.ts",
        `${'export const rogueAnchorTpl = (x: number) => `<wp:anchor distT="$'}{x}"></wp:anchor>\`;`,
      );
      const violations = runArchAstGuard(tmpDir).filter(
        (v) =>
          v.rule === "G-SOLE-WP-ANCHOR-CONSTRUCTOR" && v.file === "src/l3-commands/commands.ts",
      );
      expect(violations.length).toBe(3);
    });
  });

  it("10. catches no-kernel-to-adapters when l8-layout imports src/adapters", () => {
    withMutatedWorkspace((tmpDir) => {
      appendToFile(
        tmpDir,
        "src/l8-layout/index.ts",
        'import { CanonicalJsonCodec } from "../adapters/index.ts";\nexport const _mutAdapter = CanonicalJsonCodec;',
      );
      const dep = runDepcruise(tmpDir);
      expect(dep.status).not.toBe(0);
      expect(dep.output).toContain("no-kernel-to-adapters");
    });
  });

  it("11. catches no-src-to-outer-harness when src/ imports host/", () => {
    withMutatedWorkspace((tmpDir) => {
      appendToFile(
        tmpDir,
        "src/l1-input/index.ts",
        'import { CanvasTextMeasurer } from "../../host/index.ts";\nexport const _mutHost = CanvasTextMeasurer;',
      );
      const dep = runDepcruise(tmpDir);
      expect(dep.status).not.toBe(0);
      expect(dep.output).toContain("no-src-to-outer-harness");
    });
  });

  it("12. catches host-sdk-isolation when host/ imports workbench/", () => {
    withMutatedWorkspace((tmpDir) => {
      appendToFile(
        tmpDir,
        "host/index.ts",
        'import { buildTemplatePreset } from "../workbench/templates.ts";\nexport const _mutWb = buildTemplatePreset;',
      );
      const dep = runDepcruise(tmpDir);
      expect(dep.status).not.toBe(0);
      expect(dep.output).toContain("host-sdk-isolation");
    });
  });

  it("13. catches G-L0-L8-PLATFORM-PURITY when src/adapters uses DOM globals", () => {
    withMutatedWorkspace((tmpDir) => {
      appendToFile(
        tmpDir,
        "src/adapters/codecs/canonical-json-codec.ts",
        "export const _mutDom = () => document.createElement('div');",
      );
      const violations = runArchAstGuard(tmpDir).filter(
        (v) =>
          v.rule === "G-L0-L8-PLATFORM-PURITY" &&
          v.file === "src/adapters/codecs/canonical-json-codec.ts",
      );
      expect(violations.length).toBeGreaterThanOrEqual(1);
    });
  });

  it("14. catches G-SOLE-WP-ANCHOR-CONSTRUCTOR when <wp:anchor appears in src/l1-input", () => {
    withMutatedWorkspace((tmpDir) => {
      appendToFile(
        tmpDir,
        "src/l1-input/clipboard-staging.ts",
        'export const _mutWp = "<wp:anchor distT=\\"0\\"></wp:anchor>";',
      );
      const violations = runArchAstGuard(tmpDir).filter(
        (v) =>
          v.rule === "G-SOLE-WP-ANCHOR-CONSTRUCTOR" &&
          v.file === "src/l1-input/clipboard-staging.ts",
      );
      expect(violations.length).toBe(1);
    });
  });

  it("15. catches no-runtime-npm-deps-in-kernel when src/l0-model imports parse5", () => {
    withMutatedWorkspace((tmpDir) => {
      appendToFile(
        tmpDir,
        "src/l0-model/index.ts",
        'import { parse } from "parse5";\nexport const _mutParse5 = parse;',
      );
      const dep = runDepcruise(tmpDir);
      expect(dep.status).not.toBe(0);
      expect(dep.output).toContain("no-runtime-npm-deps-in-kernel");
    });
  });

  it("16. allows src/adapters/codecs to import unified and parse5 while blocking unapproved npm deps", () => {
    withMutatedWorkspace((tmpDir) => {
      appendToFile(
        tmpDir,
        "src/adapters/codecs/canonical-json-codec.ts",
        'import { parse } from "parse5";\nimport { unified } from "unified";\nexport const _okCodecs = { parse, unified };',
      );
      const okDep = runDepcruise(tmpDir);
      expect(okDep.status).toBe(0);

      appendToFile(
        tmpDir,
        "src/adapters/codecs/canonical-json-codec.ts",
        'import React from "react";\nexport const _badReact = React;',
      );
      const badDep = runDepcruise(tmpDir);
      expect(badDep.status).not.toBe(0);
      expect(badDep.output).toContain("adapters-npm-allowlist");
    });
  });
});
