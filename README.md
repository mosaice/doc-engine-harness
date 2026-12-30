# doc-engine-harness

[![Live Interactive Demo](https://img.shields.io/badge/Live_Demo-GitHub_Pages-2563eb?style=for-the-badge)](https://mosaice.github.io/doc-engine-harness/)

A deterministic, 9-layer paged document engine and interactive Canvas2D editor with cross-page tables, floating wrap obstacles, isolated header/footer subflows, and zero-backend multi-tab OT sync. The core (`src/l0-model`–`src/l9-view`) has zero third-party runtime dependencies and enforces strict layer boundaries at compile time.

> **[Open the Live Interactive Demo →](https://mosaice.github.io/doc-engine-harness/)**  
> Opening the site directly loads the bilingual (`中文 / EN`) interactive project guide and 9-layer architecture showcase — you can edit text, drag wrap boxes, switch templates, sync across tabs, and inspect **Architecture Lab** in the browser with no backend required.

## Quick Start

```sh
pnpm install
pnpm run dev    # http://localhost:5179
```

## What You Can Try

- **Edit on paged HiDPI canvas**: Click the page and type with CJK IME composition, drag selection, `Ctrl/⌘+A`, and `Ctrl/⌘+Z`. A virtualized `<canvas>` pool (`<= 10` canvases at `dpr=2`) keeps long documents responsive.
- **Rich formatting, Text Color & Format Painter**: Toggle bold/italic/underline, pick parameterized **Text Color** swatches (or reset to default ink) on selections or collapsed carets, and copy styles across paragraphs with the Format Painter.
- **Cross-page tables & sections**: Insert 2D merged tables (`rowSpan`/`colSpan`) with repeating headers, or split portrait/landscape sections with independent margins.
- **Header/footer subflows & dynamic fields**: Double-click top or bottom page margins to edit headers/footers with `linkToPrevious` inheritance and live `{PAGE}` / `{NUMPAGES}` atoms (two-step Backspace delete guard).
- **Floating wrap obstacles**: Drag wrap boxes and watch text reflow live, with single-step undo.
- **Switch templates**: Use the top-left **Template** menu to jump between the default overview, float layout, bilingual CJK/Latin typography, an all-elements showcase, blank page, and the **88-page 167-float benchmark** (`109` pages under the deterministic Node benchmark).
- **Multi-tab live OT sync**: Open a second tab on the same URL for `BroadcastChannel` + Web Locks leader-elected collaboration, late-join catch-up, and selective undo.
- **Architecture Lab**: Inspect L4/L5 transactions, `PageBox ===` early-exit reuse heatmaps, 5 geometric canvas overlays, L6 step time-travel scrubbing, and out-of-order OT packet queues.
- **Bilingual UI & Help**: Toggle `中文 / EN` in the top-right bar (persisted in `localStorage`) or open **Help** for shortcuts.

## Architecture at a Glance

Runtime events flow in a unidirectional loop (`L1 → L2/L3 → L4 → L5 → L6/L7/L8 → L9`), while static imports form an **acyclic hourglass DAG** enforced by [`.dependency-cruiser.cjs`](.dependency-cruiser.cjs):

| Layer | Path | Responsibility |
| --- | --- | --- |
| Spec | `spec/*.json` | Declarative element behaviors, marker settlement rules, commands & denial codes |
| L0 | `src/l0-model/` | Immutable tree, flat integer `TokenPos` addressing, versioned `AnnotationTable` |
| L1 | `src/l1-input/` | Pointer + `hitTest`, IME isolation, 5-stage clipboard pipeline, format painter |
| L2 | `src/l2-selection/` | `ResolvedPos`, branded `CanonicalSelection`, sole `commitSelectionWrite` gate |
| L3 | `src/l3-commands/` | Command chains, unified `routeSelectionRemoval`, `CommandStateSnapshot` |
| L4 | `src/l4-arbitration/` | Command admission and bounded 2-stage `sealTransaction` |
| L5 | `src/l5-step/` | Narrow algebraic waist: `Replace` / `Attr` / `Mark` / `AnnotationStep` + `StepMap` |
| L6 | `src/l6-history/` | Inverse-step stack, coalescing identity, collaborative selective undo |
| L7 | `src/l7-collab/` | Authoritative OT rebase with structural invariant checks |
| L8 | `src/l8-layout/` | `BreakToken` dual-tree pagination, float warm-start, `PageBox ===` reuse |
| L9 | `src/l9-view/` | Whitespace crop placement, `paintFormOf`, read-only toolbar view model |

Key compile-time rules: `L5` imports only `L0`; `L6` and `L7` cannot import `L3` or `L4`; `L9` cannot import `L0`, `L2`, `L4`, or `L5`; and `host/` is isolated as a thin browser shell (`host-boundary-isolation` + AST guard `G-HOST-NO-SHADOW-KERNEL` blocking shadow AST construction, tree walking, or hardcoded multi-mark logic).

For embedding with `mountEditor`, built-in codecs (`.docjson`, GFM Markdown, sanitized HTML), and custom sync transports, see [`docs/05-extension-and-harness-guide.md`](docs/05-extension-and-harness-guide.md).

## Verification Commands

All checks fail closed — `scripts/gate.ts` exits non-zero if any step is skipped or unverified.

```sh
# Ban waitForTimeout in e2e/ and check doc hygiene
node scripts/check-no-lore.ts

# Architectural guardrail mutation self-tests
pnpm run test:arch

# Fast L0 gate: Biome + tsc --noEmit + dependency-cruiser + AST guard
pnpm gate:fast

# Standard L1 gate: L0 + unit/adversarial + fast-check PBT + multi-peer DST
pnpm gate

# Real-browser Playwright E2E (headless Chromium, dpr=2, zero retries)
pnpm exec playwright test --retries=0

# Full deep gate: L1 + guardrail self-tests + Playwright + Stryker (>= 80%) + dv fork scan
REQUIRE_DV=1 node scripts/gate.ts --force deep

# Production static build (relative base "./")
pnpm exec vite build
```

## Contributing & PR Workflow

- **`main` is protected**: Direct pushes to `main` are blocked. Create a feature branch and open a pull request using `.github/pull_request_template.md`.
- **Required CI checks**: Every PR must pass both `gate` (L0 + L1 harness gate with capability-test enforcement, Playwright E2E, and `pnpm run test:arch`) and `dv-clone-scan` (SCIP + `dv` semantic clone scan).
- **Local pre-push guard**: Enable the repository hooks once per clone with `git config core.hooksPath .githooks`. `.githooks/pre-push` blocks accidental pushes to `main` before running `node scripts/gate.ts`.

## Documentation

- [`AGENTS.md`](AGENTS.md) — Navigation map and single-owner routing table
- [`docs/01-nine-layer-architecture.md`](docs/01-nine-layer-architecture.md) — Layer interfaces, invariants, and compile-time redlines
- [`docs/02-capability-ownership-matrix.md`](docs/02-capability-ownership-matrix.md) — 9-domain ownership matrix and cross-layer trace cards
- [`docs/03-adr-catalog.md`](docs/03-adr-catalog.md) — Architecture Decision Records (`ADR-01`–`ADR-12`)
- [`docs/04-adversarial-open-source-review.md`](docs/04-adversarial-open-source-review.md) — Trade-off matrix comparing 8 open-source editor engines
- [`docs/05-extension-and-harness-guide.md`](docs/05-extension-and-harness-guide.md) — Embedding, custom codecs/transports, and Playwright diagnostics
