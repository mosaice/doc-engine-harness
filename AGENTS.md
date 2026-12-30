# AGENTS.md

Architectural map and hard rules for agents working in `doc-engine-harness`.
Keep this file under 80 lines (Progressive Disclosure). Read deeper specs on demand:
- Layer interfaces & DAG: `docs/01-nine-layer-architecture.md`
- 9-domain rule ownership: `docs/02-capability-ownership-matrix.md`
- 12 ADRs & rejected traps: `docs/03-adr-catalog.md`
- Open-source adversarial review: `docs/04-adversarial-open-source-review.md`
- Extension SDK & end-to-end checklist: `docs/05-extension-and-harness-guide.md`

## Commands

```sh
pnpm gate:fast        # L0 (~2s): Biome + tsc + dependency-cruiser DAG + AST guard
pnpm gate             # L1 (~8s): fast + unit/adversarial + property/DST + capability-test check
pnpm gate:deep        # L2 (deep): full + guardrail self-tests + Stryker mutation + dv fork scan
pnpm dev              # Launch interactive dual-pane Architecture Inspector Workbench
```

## Single-Owner Routing (Edit Only Here)

| Change Type | Single Authoritative Location |
|---|---|
| Element classes (container / atomic / zero-width / dynamic field) | `spec/element-behaviors.json` -> derived in `src/l0-model/spec-derived.ts` |
| Bookmark / Comment / Field deletion & affinity policy | `spec/marker-settlement.json` -> executed in `src/l4-arbitration/marker-settlement.ts` |
| Command owner, `operationCategory`, focus `effect`, `DenialCode` | `spec/commands-and-denials.json` -> typed in `src/l3-commands/contracts.ts` |
| Document tree, flat token addressing, Branded receipts | `src/l0-model/` |
| Closed atomic steps (`Replace`/`Attr`/`Mark`/`Annotation`) & `StepMap` | `src/l5-step/` |
| Canonical selection & sole write gate `commitSelectionWrite` | `src/l2-selection/` |
| Admission check & 2-stage bounded `sealTransaction` | `src/l4-arbitration/` |
| Command chains, `routeSelectionRemoval`, `evaluateCommandStates` | `src/l3-commands/` |
| Step-branch Undo/Redo & coalescing identity | `src/l6-history/` |
| Authoritative OT rebase & selective collaborative Undo | `src/l7-collab/` |
| Dual-tree `BreakToken` pagination, early-exit `===`, field `hitTest` | `src/l8-layout/` |
| `PageViewPlacement` whitespace crop, `paintFormOf`, read-only toolbar VM | `src/l9-view/` |
| Pointer/IME/Clipboard staging pipeline & Format-Painter statechart | `src/l1-input/` |
| 6-category cross-doc dependency reconciliation | `spec/dependency-reconciliation.json` -> `src/l1-input/dependency-reconciliation.ts` |
| UAX #9 BiDi classification, visual reordering & split-caret affinity | `spec/bidi-direction.json` -> `src/l8-layout/bidi.ts` |
| Cross-page `rowSpan`/`colSpan` 2D table grid solver & paginator | `src/l8-layout/table-grid.ts` (shared primitives in `src/l8-layout/primitives.ts`) |
| Header/Footer subflows, `linkToPrevious` & isolated subflow sessions | `spec/header-footer-subflow.json` -> `src/l8-layout/header-footer.ts` + `src/l1-input/subflow-session.ts` |
| 65-page / 167-float perf budgets & incremental layout equivalence | `spec/performance-budgets.json` -> `tests/perf/perf-harness.ts` |
| Step-delta transaction time-travel log & cursor scrub | `src/l6-history/time-travel.ts` |
| Deterministic N-peer OT flight-queue network sandbox | `src/l7-collab/network-sandbox.ts` |
| Interactive Paged Editor & Architecture Lab UI (mounts `mountEditor`) | `workbench/App.tsx` + `workbench/components/` + `workbench/live-sync.ts` |
| Pluggable codecs (`CanonicalJsonCodec`, `MarkdownCodec`, `HtmlClipboardCodec`) | `src/adapters/codecs/` |
| Zero-backend multi-tab OT sequencer (`BroadcastSequencerCore`) | `src/adapters/transports/broadcast-sequencer.ts` |
| Embeddable browser runtime host (`mountEditor`, `ViewportPool`, `PagePainter`, `CaretImeCoordinator`, `FloatInteractionController`, `CanvasTextMeasurer`) | `host/` |

## Hard Prohibitions (Enforced by Compiler & `pnpm gate`)

1. **No DAG or layer violations**: `.dependency-cruiser.cjs` blocks circular imports, platform APIs in `L0-L8`, `L6/L7 -> L3/L4`, `L9 -> L0/L2/L4/L5`, and `host/ -> L3-impl/L4/L5/L6-history/L7/Node/npm`.
2. **No gate bypasses or shadow kernels**: Never forge Branded Types (`as any` / `as unknown as`) or suppress lint/TS in `src/` or `host/`; `scripts/arch-ast-guard.ts` (`G-HOST-NO-SHADOW-KERNEL`) blocks AST construction, `node.kind` walking, and hardcoded multi-mark logic in `host/`.
3. **No UI domain usurpation**: `src/l9-view/` must only read `LayoutSnapshot` and `CommandStateSnapshot`; branching on editing model dimensions in `L9` is blocked by AST guard.
4. **No duplicate rule tables**: Never hardcode element kind sets or denial string literals outside `spec/*.json`.
5. **No capability change without tests**: Modifying `src/` or `spec/` without updating `tests/` fails `pnpm gate` (`--check-capability-tests`).
6. **Honest verification**: Never claim unrun checks passed; `scripts/gate.ts` marks missing optional tools (`dv`, `scip-typescript`) as `unverified`.
7. **No direct push to `main`**: All changes must land via a feature branch + PR passing CI `gate` and `dv-clone-scan` (enable local guard via `git config core.hooksPath .githooks`).
