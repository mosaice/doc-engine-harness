/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "no-circular",
      severity: "error",
      comment: "All modules must form a strict Directed Acyclic Graph (DAG).",
      from: {},
      to: { circular: true }
    },
    {
      name: "no-src-to-outer-harness",
      severity: "error",
      comment: "Kernel layers (src/) must never import workbench, host, tests, or scripts.",
      from: { path: "^src/" },
      to: { path: "^(workbench|host|tests|scripts)/" }
    },
    {
      name: "host-sdk-isolation",
      severity: "error",
      comment: "Reusable host/ SDK must never import workbench, tests, or scripts.",
      from: { path: "^host/" },
      to: { path: "^(workbench|tests|scripts)/" }
    },
    {
      name: "host-boundary-isolation",
      severity: "error",
      comment: "host/ is a thin browser runtime shell: mutations must route through src/l1-input/, never directly importing L3 commands impl, L4 arbitration, L5 steps, L6 history mutation, or L7 collab.",
      from: { path: "^host/" },
      to: {
        path: "^src/(l3-commands/commands\\.ts$|l3-commands/index\\.ts$|l4-arbitration/|l5-step/|l6-history/history\\.ts$|l6-history/index\\.ts$|l7-collab/)"
      }
    },
    {
      name: "host-no-node-builtins",
      severity: "error",
      comment: "Browser host/ SDK must not import Node built-in modules.",
      from: { path: "^host/" },
      to: { dependencyTypes: ["core"] }
    },
    {
      name: "host-no-npm-deps",
      severity: "error",
      comment: "Browser host/ SDK has zero third-party runtime npm dependencies.",
      from: { path: "^host/" },
      to: { dependencyTypes: ["npm", "npm-dev", "npm-optional", "npm-peer"] }
    },
    {
      name: "workbench-boundary-isolation",
      severity: "error",
      comment: "workbench/ UI (except sample corpus builder workbench/templates.ts) must consume host/, src/l1-input/, src/l3-commands/contracts.ts, src/l9-view/, or src/adapters/ — never directly importing L0, L2, L3-impl, L4, L5, L6, L7, L8, or tests/.",
      from: {
        path: "^workbench/",
        pathNot: "^workbench/templates\\.ts$"
      },
      to: {
        path: "^(src/(l0-model/|l2-selection/|l3-commands/commands\\.ts$|l3-commands/index\\.ts$|l4-arbitration/|l5-step/|l6-history/|l7-collab/|l8-layout/)|tests/)"
      }
    },
    {
      name: "workbench-no-node-builtins",
      severity: "error",
      comment: "Browser workbench/ UI must not import Node built-in modules.",
      from: { path: "^workbench/" },
      to: { dependencyTypes: ["core"] }
    },
    {
      name: "no-kernel-to-adapters",
      severity: "error",
      comment: "Strict inward dependency: kernel layers (L0..L9) must never import src/adapters/.",
      from: { path: "^src/l[0-9]-" },
      to: { path: "^src/adapters/" }
    },
    {
      name: "adapters-deps",
      severity: "error",
      comment: "src/adapters/ may only depend on pure kernel primitives, dependency-reconciliation, header-footer, spec/, and approved pure-ESM AST packages (codecs only).",
      from: { path: "^src/adapters/" },
      to: {
        pathNot:
          "(^(src/adapters/|src/l0-model/|src/l1-input/dependency-reconciliation\\.ts$|src/l2-selection/|src/l5-step/|src/l7-collab/|src/l8-layout/header-footer\\.ts$|spec/))|((^|/)node_modules/(unified|remark-parse|remark-gfm|remark-stringify|parse5|@types/mdast|@types/unist|mdast|unist)(/|$))"
      }
    },
    {
      name: "adapters-codecs-npm-allowlist",
      severity: "error",
      comment: "Only src/adapters/codecs/ may import approved pure-ESM AST packages.",
      from: { path: "^src/adapters/", pathNot: "^src/adapters/codecs/" },
      to: { dependencyTypes: ["npm", "npm-dev", "npm-optional", "npm-peer"] }
    },
    {
      name: "adapters-npm-allowlist",
      severity: "error",
      comment: "src/adapters/codecs/ may only import approved pure-ESM AST packages (unified, remark-parse, remark-gfm, remark-stringify, parse5, and mdast/unist types).",
      from: { path: "^src/adapters/codecs/" },
      to: {
        dependencyTypes: ["npm", "npm-dev", "npm-optional", "npm-peer"],
        pathNot:
          "(^|/)node_modules/(unified|remark-parse|remark-gfm|remark-stringify|parse5|@types/mdast|@types/unist|mdast|unist)(/|$)"
      }
    },
    {
      name: "kernel-no-node-builtins",
      severity: "error",
      comment: "All kernel layers (src/l0..l9) must stay 100% pure ECMAScript (portable to Web Workers, QuickJS/NSH, or SSR).",
      from: { path: "^src/" },
      to: { dependencyTypes: ["core"] }
    },
    {
      name: "no-runtime-npm-deps-in-kernel",
      severity: "error",
      comment: "Kernel layers (src/l0-model..src/l9-view) have zero third-party npm dependencies.",
      from: { path: "^src/l[0-9]-" },
      to: { dependencyTypes: ["npm", "npm-dev", "npm-optional", "npm-peer"] }
    },
    {
      name: "l0-model-isolation",
      severity: "error",
      comment: "l0-model is the zero-dependency schema/tree/token bedrock; may only import l0-model and spec/.",
      from: { path: "^src/l0-model/" },
      to: { pathNot: "^(src/l0-model/|spec/)" }
    },
    {
      name: "l5-step-hourglass-waist",
      severity: "error",
      comment: "l5-step is the narrow algebraic waist; depends ONLY on l0-model and spec/ (never Selection, Commands, or Layout).",
      from: { path: "^src/l5-step/" },
      to: { pathNot: "^(src/l5-step/|src/l0-model/|spec/)" }
    },
    {
      name: "l2-selection-deps",
      severity: "error",
      comment: "l2-selection depends only on l0-model, l5-step, and spec/ (never Layout or Commands).",
      from: { path: "^src/l2-selection/" },
      to: { pathNot: "^(src/l2-selection/|src/l0-model/|src/l5-step/|spec/)" }
    },
    {
      name: "l6-history-no-business-rules",
      severity: "error",
      comment: "l6-history is physically disconnected from l3-commands and l4-arbitration so Undo/Redo can never re-trigger local business settlement.",
      from: { path: "^src/l6-history/" },
      to: { pathNot: "^(src/l6-history/|src/l0-model/|src/l2-selection/|src/l5-step/|spec/)" }
    },
    {
      name: "l7-collab-no-business-rules",
      severity: "error",
      comment: "l7-collab is physically disconnected from l3-commands and l4-arbitration so remote OT replay never triggers local admission/seal.",
      from: { path: "^src/l7-collab/" },
      to: { pathNot: "^(src/l7-collab/|src/l0-model/|src/l2-selection/|src/l5-step/|spec/)" }
    },
    {
      name: "l4-arbitration-deps",
      severity: "error",
      comment: "l4-arbitration settles constraints over l0-model, l2-selection, l5-step, and spec/.",
      from: { path: "^src/l4-arbitration/" },
      to: { pathNot: "^(src/l4-arbitration/|src/l0-model/|src/l2-selection/|src/l5-step/|spec/)" }
    },
    {
      name: "l3-commands-deps",
      severity: "error",
      comment: "l3-commands orchestrates intents over l4-arbitration, l2-selection, l5-step, l0-model, and spec/ (never Layout or View).",
      from: { path: "^src/l3-commands/" },
      to: { pathNot: "^(src/l3-commands/|src/l4-arbitration/|src/l2-selection/|src/l5-step/|src/l0-model/|spec/)" }
    },
    {
      name: "l8-layout-dual-tree-isolation",
      severity: "error",
      comment: "l8-layout is a pure read-only dual-tree projection over l0-model, l5-step (Mapping), and spec/.",
      from: { path: "^src/l8-layout/" },
      to: { pathNot: "^(src/l8-layout/|src/l0-model/|src/l5-step/|spec/)" }
    },
    {
      name: "l9-view-no-model-or-rule-usurpation",
      severity: "error",
      comment: "l9-view may ONLY consume l8-layout geometry, l3-commands/contracts (CommandStateSnapshot), and spec/commands-and-denials.json. Direct access to l0-model, l2-selection, l4-arbitration, or l5-step is forbidden.",
      from: { path: "^src/l9-view/" },
      to: {
        pathNot: "^(src/l9-view/|src/l8-layout/|src/l3-commands/contracts\\.ts$|spec/commands-and-denials\\.json$)"
      }
    },
    {
      name: "l1-input-outer-shell-deps",
      severity: "error",
      comment: "l1-input is the outer ingress & coordinator shell over src/ and spec/ only.",
      from: { path: "^src/l1-input/" },
      to: { pathNot: "^(src/|spec/)" }
    }
  ],
  options: {
    doNotFollow: {
      path: "node_modules"
    },
    tsPreCompilationDeps: true,
    tsConfig: {
      fileName: "tsconfig.json"
    }
  }
};
