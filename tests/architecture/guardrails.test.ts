import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runArchAstGuard } from "../../scripts/arch-ast-guard.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const DEPCRUISE_BIN = path.join(REPO_ROOT, "node_modules/.bin/depcruise");
const DEPCRUISE_TEST_TIMEOUT_MS = 20_000;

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
      ["src", "host", "workbench", "--config", ".dependency-cruiser.cjs", "--output-type", "err"],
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
  it("baseline snapshot passes both depcruise DAG and AST guard with 0 violations", {
    timeout: DEPCRUISE_TEST_TIMEOUT_MS,
  }, () => {
    withMutatedWorkspace((tmpDir) => {
      const astViolations = runArchAstGuard(tmpDir);
      expect(astViolations).toEqual([]);

      const dep = runDepcruise(tmpDir);
      expect(dep.status).toBe(0);
    });
  });

  it("1. catches l6-history-no-business-rules when l6-history imports l4-arbitration", {
    timeout: DEPCRUISE_TEST_TIMEOUT_MS,
  }, () => {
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

  it("2. catches l7-collab-no-business-rules when l7-collab imports l3-commands", {
    timeout: DEPCRUISE_TEST_TIMEOUT_MS,
  }, () => {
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

  it("3. catches l9-view-no-model-or-rule-usurpation when l9-view imports l0-model", {
    timeout: DEPCRUISE_TEST_TIMEOUT_MS,
  }, () => {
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

  it("4. catches l5-step-hourglass-waist when l5-step imports l2-selection", {
    timeout: DEPCRUISE_TEST_TIMEOUT_MS,
  }, () => {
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

  it("10. catches no-kernel-to-adapters when l8-layout imports src/adapters", {
    timeout: DEPCRUISE_TEST_TIMEOUT_MS,
  }, () => {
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

  it("11. catches no-src-to-outer-harness when src/ imports host/", {
    timeout: DEPCRUISE_TEST_TIMEOUT_MS,
  }, () => {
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

  it("12. catches host-sdk-isolation when host/ imports workbench/", {
    timeout: DEPCRUISE_TEST_TIMEOUT_MS,
  }, () => {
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

  it("15. catches no-runtime-npm-deps-in-kernel when src/l0-model imports parse5", {
    timeout: DEPCRUISE_TEST_TIMEOUT_MS,
  }, () => {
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

  it("16. allows src/adapters/codecs to import unified and parse5 while blocking unapproved npm deps", {
    timeout: DEPCRUISE_TEST_TIMEOUT_MS,
  }, () => {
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

  it("17. catches G-NO-SUPPRESSION and G-NO-DOUBLE-CAST inside host/", () => {
    withMutatedWorkspace((tmpDir) => {
      appendToFile(
        tmpDir,
        "host/viewport-pool.ts",
        "// @ts-expect-error\nexport const _badCast = ({} as unknown as string) || ({} as any);",
      );
      const violations = runArchAstGuard(tmpDir).filter((v) => v.file === "host/viewport-pool.ts");
      expect(violations.some((v) => v.rule === "G-NO-SUPPRESSION")).toBe(true);
      expect(violations.filter((v) => v.rule === "G-NO-DOUBLE-CAST").length).toBeGreaterThanOrEqual(
        2,
      );
    });
  });

  it("18. catches G-HOST-NO-SHADOW-KERNEL for AST construction, node.kind walking, namespace calls, and multi-mark hardcoding in host/", () => {
    withMutatedWorkspace((tmpDir) => {
      appendToFile(
        tmpDir,
        "host/float-interaction.ts",
        [
          'import * as l0 from "../src/l0-model/index.ts";',
          'import { createParagraph } from "../src/l0-model/index.ts";',
          "export function _badShadow(node: { kind: string; marks: string[] }) {",
          '  if (node.kind === "paragraph") return createParagraph([]);',
          '  switch (node.kind) { case "table": return l0.createText("x"); default: break; }',
          '  if (node.marks.includes("bold") && node.marks.includes("italic")) return null;',
          "  return null;",
          "}",
        ].join("\n"),
      );
      const violations = runArchAstGuard(tmpDir).filter(
        (v) => v.file === "host/float-interaction.ts" && v.rule === "G-HOST-NO-SHADOW-KERNEL",
      );
      // Import + direct call + namespace call + .kind === "paragraph" + switch case "table" + multi-mark includes
      expect(violations.length).toBeGreaterThanOrEqual(6);
    });
  });

  it("19. catches host-boundary-isolation when host/ directly imports L4/L5/L6-history/L7/L3", {
    timeout: DEPCRUISE_TEST_TIMEOUT_MS,
  }, () => {
    withMutatedWorkspace((tmpDir) => {
      appendToFile(
        tmpDir,
        "host/mount-editor.ts",
        'import { applyStep } from "../src/l5-step/index.ts";\nexport const _mutHostStep = applyStep;',
      );
      const dep = runDepcruise(tmpDir);
      expect(dep.status).not.toBe(0);
      expect(dep.output).toContain("host-boundary-isolation");
    });

    withMutatedWorkspace((tmpDir) => {
      appendToFile(
        tmpDir,
        "host/mount-editor.ts",
        'import { recordLocalCollabSteps } from "../src/l7-collab/index.ts";\nexport const _mutHostCollab = recordLocalCollabSteps;',
      );
      const dep = runDepcruise(tmpDir);
      expect(dep.status).not.toBe(0);
      expect(dep.output).toContain("host-boundary-isolation");
    });
  });

  it("20. catches host-no-node-builtins and host-no-npm-deps inside host/", {
    timeout: DEPCRUISE_TEST_TIMEOUT_MS,
  }, () => {
    withMutatedWorkspace((tmpDir) => {
      appendToFile(
        tmpDir,
        "host/viewport-pool.ts",
        'import fs from "node:fs";\nexport const _mutFs = fs;',
      );
      const dep = runDepcruise(tmpDir);
      expect(dep.status).not.toBe(0);
      expect(dep.output).toContain("host-no-node-builtins");
    });

    withMutatedWorkspace((tmpDir) => {
      appendToFile(
        tmpDir,
        "host/viewport-pool.ts",
        'import React from "react";\nexport const _mutReact = React;',
      );
      const dep = runDepcruise(tmpDir);
      expect(dep.status).not.toBe(0);
      expect(dep.output).toContain("host-no-npm-deps");
    });
  });

  it("21a. catches workbench-boundary-isolation when workbench/toolbar-defs.ts imports L0", {
    timeout: DEPCRUISE_TEST_TIMEOUT_MS,
  }, () => {
    withMutatedWorkspace((tmpDir) => {
      appendToFile(
        tmpDir,
        "workbench/toolbar-defs.ts",
        'import { resolvePos } from "../src/l0-model/index.ts";\nexport const _mutWbL0 = resolvePos;',
      );
      const dep = runDepcruise(tmpDir);
      expect(dep.status).not.toBe(0);
      expect(dep.output).toContain("workbench-boundary-isolation");
    });
  });

  it("21b. catches workbench-boundary-isolation when workbench/live-sync.ts imports L5", {
    timeout: DEPCRUISE_TEST_TIMEOUT_MS,
  }, () => {
    withMutatedWorkspace((tmpDir) => {
      appendToFile(
        tmpDir,
        "workbench/live-sync.ts",
        'import { Slice } from "../src/l5-step/index.ts";\nexport const _mutWbL5 = Slice;',
      );
      const dep = runDepcruise(tmpDir);
      expect(dep.status).not.toBe(0);
      expect(dep.output).toContain("workbench-boundary-isolation");
    });
  });

  it("21c. catches workbench-boundary-isolation when workbench/live-sync.ts imports L8", {
    timeout: DEPCRUISE_TEST_TIMEOUT_MS,
  }, () => {
    withMutatedWorkspace((tmpDir) => {
      appendToFile(
        tmpDir,
        "workbench/live-sync.ts",
        'import { queryCaretGeometry } from "../src/l8-layout/index.ts";\nexport const _mutWbL8 = queryCaretGeometry;',
      );
      const dep = runDepcruise(tmpDir);
      expect(dep.status).not.toBe(0);
      expect(dep.output).toContain("workbench-boundary-isolation");
    });
  });

  it("21d. catches workbench-boundary-isolation when workbench/App.tsx imports L4", {
    timeout: DEPCRUISE_TEST_TIMEOUT_MS,
  }, () => {
    withMutatedWorkspace((tmpDir) => {
      appendToFile(
        tmpDir,
        "workbench/App.tsx",
        'import { sealTransaction } from "../src/l4-arbitration/index.ts";\nexport const _mutWbL4 = sealTransaction;',
      );
      const dep = runDepcruise(tmpDir);
      expect(dep.status).not.toBe(0);
      expect(dep.output).toContain("workbench-boundary-isolation");
    });
  });

  it("22. catches workbench-no-node-builtins inside workbench/", {
    timeout: DEPCRUISE_TEST_TIMEOUT_MS,
  }, () => {
    withMutatedWorkspace((tmpDir) => {
      appendToFile(
        tmpDir,
        "workbench/live-sync.ts",
        'import fs from "node:fs";\nexport const _mutWbFs = fs;',
      );
      const dep = runDepcruise(tmpDir);
      expect(dep.status).not.toBe(0);
      expect(dep.output).toContain("workbench-no-node-builtins");
    });
  });

  it("23. catches G-WORKBENCH-NO-SHADOW-KERNEL, G-NO-SUPPRESSION, and G-NO-DOUBLE-CAST in workbench/ while exempting workbench/templates.ts only from shadow-kernel AST checks", () => {
    withMutatedWorkspace((tmpDir) => {
      appendToFile(
        tmpDir,
        "workbench/toolbar-defs.ts",
        [
          "// @ts-ignore",
          'import { createParagraph } from "../src/l0-model/index.ts";',
          "export function _badWbShadow(node: { kind: string; marks: string[] }) {",
          "  const x = node as unknown as string;",
          '  if (node.kind === "paragraph") return createParagraph([]);',
          '  if (node.marks.includes("bold") && node.marks.includes("italic")) return x;',
          "  return null;",
          "}",
        ].join("\n"),
      );
      const violations = runArchAstGuard(tmpDir).filter(
        (v) => v.file === "workbench/toolbar-defs.ts",
      );
      expect(violations.some((v) => v.rule === "G-NO-SUPPRESSION")).toBe(true);
      expect(violations.some((v) => v.rule === "G-NO-DOUBLE-CAST")).toBe(true);
      expect(
        violations.filter((v) => v.rule === "G-WORKBENCH-NO-SHADOW-KERNEL").length,
      ).toBeGreaterThanOrEqual(4);
    });

    // workbench/templates.ts is exempt from shadow-kernel AST construction, but NOT from suppression/double-cast bans
    withMutatedWorkspace((tmpDir) => {
      appendToFile(
        tmpDir,
        "workbench/templates.ts",
        "// @ts-expect-error\nexport const _badTplCast = {} as any;",
      );
      const violations = runArchAstGuard(tmpDir).filter((v) => v.file === "workbench/templates.ts");
      expect(violations.some((v) => v.rule === "G-NO-SUPPRESSION")).toBe(true);
      expect(violations.some((v) => v.rule === "G-NO-DOUBLE-CAST")).toBe(true);
      expect(violations.some((v) => v.rule === "G-WORKBENCH-NO-SHADOW-KERNEL")).toBe(false);
    });
  });
});
