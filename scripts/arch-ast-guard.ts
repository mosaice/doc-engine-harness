import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import elementSpecJson from "../spec/element-behaviors.json" with { type: "json" };
import { MARK_ORDER } from "../src/l0-model/marks.ts";

export interface GuardViolation {
  rule: string;
  file: string;
  line: number;
  message: string;
}

// Derived directly from single source of truth `spec/element-behaviors.json`
const ELEMENT_KIND_LITERALS = new Set(Object.keys(elementSpecJson.elements));
const HOST_FORBIDDEN_AST_ELEMENT_KINDS = new Set(
  Object.keys(elementSpecJson.elements).filter((k) => k !== "text"),
);

const HOST_FORBIDDEN_SHADOW_KERNEL_SYMBOLS = new Set([
  "createDocument",
  "createParagraph",
  "createSectionBreak",
  "createText",
  "createAtom",
  "createTable",
  "createTableRow",
  "createTableCell",
  "applyStep",
  "invertStep",
  "rebaseStep",
  "sealTransaction",
  "executeCommand",
  "commitSelectionWrite",
  "recordLocalHistoryTransaction",
  "recordLocalCollabSteps",
]);

const HOST_MARK_LITERALS = new Set<string>(MARK_ORDER);

// Explicitly exempt sample document preset builder from shadow-kernel AST constructor checks.
const WORKBENCH_SHADOW_KERNEL_EXEMPT = new Set<string>(["workbench/templates.ts"]);

const FORBIDDEN_L9_DIMENSION_PROPS = new Set([
  "nodeKind",
  "selectionKind",
  "sectionProps",
  "operationCategory",
  "trackRevisions",
  "rowSpan",
  "colSpan",
  "annotations",
]);

const FORBIDDEN_PLATFORM_GLOBALS_L0_L8 = new Set([
  "window",
  "document",
  "navigator",
  "localStorage",
  "DOMParser",
  "HTMLElement",
  "HTMLCanvasElement",
  "process",
  "Buffer",
]);

function collectTsFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTsFiles(full, out);
    } else if (entry.isFile() && (full.endsWith(".ts") || full.endsWith(".tsx"))) {
      out.push(full);
    }
  }
  return out;
}

export function runArchAstGuard(rootDir: string): GuardViolation[] {
  const files = [
    ...collectTsFiles(path.join(rootDir, "src")),
    ...collectTsFiles(path.join(rootDir, "host")),
    ...collectTsFiles(path.join(rootDir, "workbench")),
  ];
  const violations: GuardViolation[] = [];

  for (const absFile of files) {
    const relFile = path.relative(rootDir, absFile).replaceAll(path.sep, "/");
    const sourceText = fs.readFileSync(absFile, "utf8");
    const scriptKind = absFile.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(relFile, sourceText, ts.ScriptTarget.ES2023, true, scriptKind);

    const lineOf = (pos: number): number => sf.getLineAndCharacterOfPosition(pos).line + 1;

    const isHost = relFile.startsWith("host/");
    const isWorkbench = relFile.startsWith("workbench/");
    const isWorkbenchShadowChecked = isWorkbench && !WORKBENCH_SHADOW_KERNEL_EXEMPT.has(relFile);
    const isOuterShellShadowChecked = isHost || isWorkbenchShadowChecked;
    const shadowRuleName = isHost ? "G-HOST-NO-SHADOW-KERNEL" : "G-WORKBENCH-NO-SHADOW-KERNEL";
    const isL9 = relFile.startsWith("src/l9-view/");
    const isPureLayer = /^src\/(l[02345678]-|adapters\/)/.test(relFile);
    const scopeLabel = isHost ? "host/" : isWorkbench ? "workbench/" : "kernel src/";

    // 1) Ban all directive suppressions in src/, host/, and workbench/
    const suppressionRegex = /@(?:ts-ignore|ts-expect-error)|biome-ignore|eslint-disable/g;
    let suppressionMatch = suppressionRegex.exec(sourceText);
    while (suppressionMatch !== null) {
      violations.push({
        rule: "G-NO-SUPPRESSION",
        file: relFile,
        line: lineOf(suppressionMatch.index),
        message: `Suppression comment '${suppressionMatch[0]}' is forbidden in ${scopeLabel}.`,
      });
      suppressionMatch = suppressionRegex.exec(sourceText);
    }

    const inspectBranchCondition = (cond: ts.Expression): void => {
      const checkNode = (n: ts.Node): void => {
        if (ts.isPropertyAccessExpression(n) && FORBIDDEN_L9_DIMENSION_PROPS.has(n.name.text)) {
          violations.push({
            rule: "G-L9-NO-DOMAIN-BRANCH",
            file: relFile,
            line: lineOf(n.getStart()),
            message: `L9 view must not branch on editing domain property '.${n.name.text}'. Consume CommandStateSnapshot or LayoutSnapshot instead.`,
          });
        }
        ts.forEachChild(n, checkNode);
      };
      checkNode(cond);
    };

    const hostHardcodedMarks = new Map<string, number>();

    const visit = (node: ts.Node): void => {
      // 2) Ban `as any` and `as unknown as T` double-cast Brand forgery in src/, host/, and workbench/
      if (ts.isAsExpression(node)) {
        if (node.type.kind === ts.SyntaxKind.AnyKeyword) {
          violations.push({
            rule: "G-NO-DOUBLE-CAST",
            file: relFile,
            line: lineOf(node.getStart()),
            message: `\`as any\` cast is forbidden in ${scopeLabel}.`,
          });
        }
        if (
          ts.isAsExpression(node.expression) &&
          node.expression.type.kind === ts.SyntaxKind.UnknownKeyword
        ) {
          violations.push({
            rule: "G-NO-DOUBLE-CAST",
            file: relFile,
            line: lineOf(node.getStart()),
            message: `\`as unknown as T\` double cast is forbidden in ${scopeLabel}.`,
          });
        }
      }

      // 3) L9 UI must never branch on editing model dimensions
      if (isL9) {
        if (ts.isIfStatement(node) || ts.isConditionalExpression(node)) {
          const cond = ts.isIfStatement(node) ? node.expression : node.condition;
          inspectBranchCondition(cond);
        } else if (ts.isSwitchStatement(node)) {
          inspectBranchCondition(node.expression);
        }
      }

      // 4) Single-source spec guard: ban ad-hoc array literals enumerating >=2 element kinds in src/, host/, and workbench/
      if (ts.isArrayLiteralExpression(node)) {
        const matchedKinds = node.elements.filter(
          (el): el is ts.StringLiteral =>
            ts.isStringLiteral(el) && ELEMENT_KIND_LITERALS.has(el.text),
        );
        if (matchedKinds.length >= 2) {
          violations.push({
            rule: "G-SINGLE-SPEC-SOURCE",
            file: relFile,
            line: lineOf(node.getStart()),
            message: `Ad-hoc element kind collection [${matchedKinds.map((m) => `"${m.text}"`).join(", ")}] is forbidden outside spec/element-behaviors.json.`,
          });
        }
      }

      // 5) Platform purity for L0-L8 (portable to Workers / QuickJS / headless)
      if (isPureLayer && ts.isIdentifier(node) && FORBIDDEN_PLATFORM_GLOBALS_L0_L8.has(node.text)) {
        const parent = node.parent;
        const isPropName =
          (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
          (ts.isPropertyAssignment(parent) && parent.name === node) ||
          (ts.isPropertySignature(parent) && parent.name === node) ||
          ts.isTypeNode(parent);
        if (!isPropName) {
          violations.push({
            rule: "G-L0-L8-PLATFORM-PURITY",
            file: relFile,
            line: lineOf(node.getStart()),
            message: `Platform global '${node.text}' is forbidden in pure kernel layer (${relFile}).`,
          });
        }
      }

      // 6) Host & Workbench anti-shadow-kernel guard: keep outer browser shells free of AST construction,
      //    direct L3-L7 kernel mutation calls, L0 node.kind tree-walking, or hardcoded multi-mark logic.
      if (isOuterShellShadowChecked) {
        if (ts.isImportSpecifier(node)) {
          const imported = (node.propertyName ?? node.name).text;
          if (HOST_FORBIDDEN_SHADOW_KERNEL_SYMBOLS.has(imported)) {
            violations.push({
              rule: shadowRuleName,
              file: relFile,
              line: lineOf(node.getStart()),
              message: `${scopeLabel} must not import kernel constructor/mutator '${imported}'. Route document logic through src/ layers.`,
            });
          }
        }

        if (ts.isCallExpression(node)) {
          const calleeName = ts.isIdentifier(node.expression)
            ? node.expression.text
            : ts.isPropertyAccessExpression(node.expression)
              ? node.expression.name.text
              : null;
          if (calleeName !== null && HOST_FORBIDDEN_SHADOW_KERNEL_SYMBOLS.has(calleeName)) {
            violations.push({
              rule: shadowRuleName,
              file: relFile,
              line: lineOf(node.getStart()),
              message: `${scopeLabel} must not call kernel constructor/mutator '${calleeName}()'. Route document logic through src/ layers.`,
            });
          }
        }

        if (
          ts.isSwitchStatement(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === "kind"
        ) {
          for (const clause of node.caseBlock.clauses) {
            if (
              ts.isCaseClause(clause) &&
              ts.isStringLiteral(clause.expression) &&
              HOST_FORBIDDEN_AST_ELEMENT_KINDS.has(clause.expression.text)
            ) {
              violations.push({
                rule: shadowRuleName,
                file: relFile,
                line: lineOf(clause.getStart()),
                message: `${scopeLabel} must not switch on L0 AST element kind 'case "${clause.expression.text}"'. Move tree traversal into src/l0-model/ or src/adapters/codecs/.`,
              });
            }
          }
        }

        if (
          ts.isBinaryExpression(node) &&
          (node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
            node.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken)
        ) {
          const checkKindCompare = (expr: ts.Expression, lit: ts.Expression): void => {
            if (
              ts.isPropertyAccessExpression(expr) &&
              expr.name.text === "kind" &&
              ts.isStringLiteral(lit) &&
              HOST_FORBIDDEN_AST_ELEMENT_KINDS.has(lit.text)
            ) {
              violations.push({
                rule: shadowRuleName,
                file: relFile,
                line: lineOf(node.getStart()),
                message: `${scopeLabel} must not walk or branch on L0 AST element kind '.kind === "${lit.text}"'. Move tree traversal into src/l0-model/ or src/adapters/codecs/.`,
              });
            }
          };
          checkKindCompare(node.left, node.right);
          checkKindCompare(node.right, node.left);
        }

        if (
          ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === "includes" &&
          node.arguments.length === 1 &&
          ts.isStringLiteral(node.arguments[0]!) &&
          HOST_MARK_LITERALS.has(node.arguments[0]!.text)
        ) {
          const mark = node.arguments[0]!.text;
          if (!hostHardcodedMarks.has(mark)) {
            hostHardcodedMarks.set(mark, lineOf(node.getStart()));
          }
        }
      }

      ts.forEachChild(node, visit);
    };

    visit(sf);

    if (isOuterShellShadowChecked && hostHardcodedMarks.size >= 2) {
      const marksList = [...hostHardcodedMarks.keys()].sort();
      const firstLine = Math.min(...hostHardcodedMarks.values());
      violations.push({
        rule: shadowRuleName,
        file: relFile,
        line: firstLine,
        message: `${scopeLabel} must not hardcode multi-mark branching (${marksList.map((m) => `"${m}"`).join(", ")}). Delegate mark logic to src/l0-model/, src/l3-commands/, or src/l8-layout/resolveFragmentFontSpec.`,
      });
    }
  }

  return violations;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const rootArgIdx = process.argv.indexOf("--root");
  const rootDir =
    rootArgIdx !== -1 && process.argv[rootArgIdx + 1]
      ? path.resolve(process.argv[rootArgIdx + 1]!)
      : process.cwd();
  const violations = runArchAstGuard(rootDir);
  if (violations.length > 0) {
    for (const v of violations) {
      console.error(`[${v.rule}] ${v.file}:${v.line} - ${v.message}`);
    }
    process.exit(1);
  }
  console.log("arch-ast-guard: 0 violations.");
}
