import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import elementSpecJson from "../spec/element-behaviors.json" with { type: "json" };

export interface GuardViolation {
  rule: string;
  file: string;
  line: number;
  message: string;
}

// Derived directly from single source of truth `spec/element-behaviors.json`
const ELEMENT_KIND_LITERALS = new Set(Object.keys(elementSpecJson.elements));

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

const SOLE_WP_ANCHOR_FILE = "src/adapters/ooxml-dialect/ooxml-vml-anticorruption.ts";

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
  const srcDir = path.join(rootDir, "src");
  const files = collectTsFiles(srcDir);
  const violations: GuardViolation[] = [];

  for (const absFile of files) {
    const relFile = path.relative(rootDir, absFile).replaceAll(path.sep, "/");
    const sourceText = fs.readFileSync(absFile, "utf8");
    const scriptKind = absFile.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(relFile, sourceText, ts.ScriptTarget.ES2023, true, scriptKind);

    const lineOf = (pos: number): number => sf.getLineAndCharacterOfPosition(pos).line + 1;

    // 1) Ban all directive suppressions in src/
    const suppressionRegex = /@(?:ts-ignore|ts-expect-error)|biome-ignore|eslint-disable/g;
    let suppressionMatch = suppressionRegex.exec(sourceText);
    while (suppressionMatch !== null) {
      violations.push({
        rule: "G-NO-SUPPRESSION",
        file: relFile,
        line: lineOf(suppressionMatch.index),
        message: `Suppression comment '${suppressionMatch[0]}' is forbidden in kernel src/.`,
      });
      suppressionMatch = suppressionRegex.exec(sourceText);
    }

    const isL9 = relFile.startsWith("src/l9-view/");
    const isPureLayer = /^src\/(l[02345678]-|adapters\/)/.test(relFile);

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

    const visit = (node: ts.Node): void => {
      // 2) Ban `as any` and `as unknown as T` double-cast Brand forgery
      if (ts.isAsExpression(node)) {
        if (node.type.kind === ts.SyntaxKind.AnyKeyword) {
          violations.push({
            rule: "G-NO-DOUBLE-CAST",
            file: relFile,
            line: lineOf(node.getStart()),
            message: "`as any` cast is forbidden in kernel src/.",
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
            message: "`as unknown as T` Brand-forgery cast is forbidden in kernel src/.",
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

      // 4) Single-source spec guard: ban ad-hoc array literals enumerating >=2 element kinds in src/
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

      // 6) Sole <wp:anchor> constructor guard: ban `<wp:anchor` literals outside ooxml-vml-anticorruption.ts
      if (
        relFile !== SOLE_WP_ANCHOR_FILE &&
        (ts.isStringLiteral(node) ||
          ts.isNoSubstitutionTemplateLiteral(node) ||
          ts.isTemplateHead(node) ||
          ts.isTemplateMiddle(node) ||
          ts.isTemplateTail(node)) &&
        node.text.includes("<wp:anchor")
      ) {
        violations.push({
          rule: "G-SOLE-WP-ANCHOR-CONSTRUCTOR",
          file: relFile,
          line: lineOf(node.getStart()),
          message: `'<wp:anchor' literal is forbidden outside ${SOLE_WP_ANCHOR_FILE}. Use buildWpAnchorXml instead.`,
        });
      }

      ts.forEachChild(node, visit);
    };

    visit(sf);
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
