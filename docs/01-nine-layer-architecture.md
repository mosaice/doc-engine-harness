# 01. Nine-Layer Reference Architecture (Runtime Loop × Acyclic Hourglass DAG)

> This document specifies the forward reference architecture of `doc-engine-harness`: what state each layer owns, which deep-module interfaces it exposes, which mathematical and geometric invariants it enforces, and which compile-time/static gates reject boundary violations immediately.

---

## 1. Core Principle: Separate Runtime Dataflow from Compile-Time Dependencies

Architectural drift in document editors usually starts by conflating two distinct topologies:

1. **Runtime Unidirectional Event Loop**:
   Physical input enters `L1` → read-only geometry lookup in `L8` → `L2` selection gate / `L3` command routing → `L4` admission & bounded 2-stage `sealTransaction` → closed atomic `L5` `Step` objects → fan-out to `L6` history, `L7` collaborative OT rebase, and `L8` dual-tree incremental pagination → `L9` pure view projection and toolbar view-model rendering.
2. **Compile-Time Acyclic Hourglass DAG** (enforced by [`.dependency-cruiser.cjs`](../.dependency-cruiser.cjs)):
   - **`spec/` + `l0-model`** form a zero-side-effect foundation.
   - **`l5-step` depends ONLY on `l0-model`**: it has no knowledge of selections, commands, layout, or DOM, forming a narrow algebraic waist.
   - **`l6-history` and `l7-collab` are physically disconnected from `l3-commands` and `l4-arbitration`**: undo and remote OT replay can never re-trigger local business admission or section sealing.
   - **`l9-view` is physically disconnected from `l0-model`, `l2-selection`, `l4-arbitration`, and `l5-step`**: UI components consume only `LayoutSnapshot` (rendering) and `CommandStateSnapshot` (button enablement and denial codes).
   - **`host/` is a thin browser shell physically isolated from kernel internals**: `.dependency-cruiser.cjs` (`host-boundary-isolation`, `host-no-node-builtins`, `host-no-npm-deps`) blocks `host/` from importing `L3` command implementations, `L4`, `L5`, `L6` history mutators, or `L7`, while `scripts/arch-ast-guard.ts` (`G-NO-SUPPRESSION`, `G-NO-DOUBLE-CAST`, `G-HOST-NO-SHADOW-KERNEL`) prevents shadow AST construction, tree walking, or hardcoded multi-mark branching in `host/`.

---

## 2. Layer-by-Layer Deep-Module Contracts & Redlines

### `spec/*.json`: Declarative Single Source of Truth
- **Ownership**: Centralizes classification tables that otherwise get duplicated across model, layout, import/export, and UI:
  - [`spec/element-behaviors.json`](../spec/element-behaviors.json): container/inline flags, token sizing, `minChildren`, `layoutFeedback` computed-field markers, `twoStepDelete`, and single-object selection rules.
  - [`spec/marker-settlement.json`](../spec/marker-settlement.json): bookmark and comment retention/migration policies and `assoc = ±1` boundary affinity across range deletion, find-replace, and container clear.
  - [`spec/commands-and-denials.json`](../spec/commands-and-denials.json): single command owner, `operationCategory`, focus `effect`, history coalescing flag, and localized `DenialCode` catalog.
- **Hard Gate**: `scripts/arch-ast-guard.ts` (`G-SINGLE-SPEC-SOURCE`) forbids ad-hoc element-kind arrays inside `src/`.

---

### `L0` (`src/l0-model/`): Immutable Document Tree, Flat Token Addressing & Interval Table
- **Primary Exports**:
  - `DocumentNode` / `BlockNode` (`ParagraphNode` | `TableNode` | `SectionBreakNode`) / `InlineNode` (`TextNode` | `InlineAtomNode`)
  - Parameterized `Mark` primitives (`MarkType | { type, attrs? }`) with single-exit canonicalization, comparison, and merge helpers (`src/l0-model/marks.ts`)
  - `AnnotationTable` (first-class versioned bookmark/comment interval table, avoiding raw open/close sentinel nodes inside paragraphs)
  - `nodeSize(node)`, `contentSize(container)`, `resolvePos(doc, rawPos) -> ResolvedPos`
  - `validateDocumentInvariants(doc, annotations)`
- **Core Invariants**:
  - **Unique Flat Token Coordinate**: Document content starts at `0`; every non-root container open/close tag costs `1` token (`nodeSize = 2 + contentSize`); each UTF-16 code unit in `TextNode` costs `1`; each inline atom (`inline_image`, `page_number`, `num_pages`, `comment_ref`) costs exactly `1` (no interior caret stop).
  - **No Empty Text Leaves (Invariant G1)**: `normalizeInlineChildren` strips zero-length `TextNode`s and coalesces adjacent same-`MarkSet` text runs; pending typing marks live exclusively in `CanonicalSelection.storedMarks`.

---

### `L5` (`src/l5-step/`): Closed Algebraic Waist & Bidirectional Position Mapping
- **Primary Exports**:
  - Closed discriminated union `Step = ReplaceStep | AttrStep | MarkStep | AnnotationStep`
  - `Slice(content, openStart, openEnd)`, `sliceDoc(doc, from, to)`, `replaceDoc(doc, from, to, slice)`
  - `StepMap` & `Mapping`: `map(pos, assoc)`, `mapResult(pos, assoc)`, `invert()`, `touchedRangeInOldDoc()`
  - `applyStep(state, step)`, `invertStep(oldState, step)`, `rebaseStep(step, overMapping, targetDoc)`
- **Core Invariants**:
  - **Token Conservation**: For any valid `ReplaceStep(from, to, slice)`, `contentSize(after) === contentSize(before) - (to - from) + slice.size`.
  - **Left-Identity Preservation (`preserve-left`)**: Splitting or joining paragraphs retains the left container's `id`; newly created right-side fragments receive fresh IDs.
  - **Structural Sharing (`===`)**: Untouched sibling blocks and subtrees preserve exact object reference identity (`oldBlock === newBlock`), enabling $O(1)$ downstream cache hits in `L8`.

---

### `L2` (`src/l2-selection/`): Polymorphic Branded Selection, Sole Write Gate & Focus Statechart
- **Primary Exports**:
  - Branded type `CanonicalSelection` (`text` | `node` | `cell`)
  - Sole write gate `commitSelectionWrite(doc, candidate, source) -> CanonicalSelection`
  - `selectionComparisonKey(sel)`, `mapSelectionThroughMapping(doc, sel, mapping)`
  - `utf16OffsetFromUtf8Bytes` / `utf8BytesFromUtf16Offset` (branded `Utf8ByteOffset` / `Utf16Offset` FFI boundary helpers)
  - `FocusOwnerStatechart` (`holdSurface`, `handBack`, `settleAfterCommand`)
- **Hard Redline**: No bypass assignment of raw selection objects; `scripts/arch-ast-guard.ts` (`G-NO-DOUBLE-CAST`) blocks `as any` and `as unknown as CanonicalSelection` brand forgery.

---

### `L4` (`src/l4-arbitration/`): Capability Admission & Deterministic Bounded `sealTransaction`
- **Primary Exports**:
  - `evaluateCommandAdmission(state, commandId) -> AdmissionResult`
  - `settleRemovalMarkers(ctx)`, `buildCellClearFourStepPlan(doc, annotations, cellPos)`
  - `sealTransaction(draft) -> SealOutcome` (produces branded `SealedTransaction`)
- **Core Invariants**:
  - **Deterministic Bounded Topological Order**: `Stage 1: Marker settlement (bookmarks/comments)` → `Stage 2: Structural post-repair (remove 0-row tables, ensure trailing paragraph after terminal table or section_break; hard cap MAX_STRUCTURAL_PASSES = 2)`.
  - **Fail-Closed Atomicity**: Sealing validates `validateDocumentInvariants`; any non-convergence or schema violation rejects and rolls back the entire transaction (`SEAL_INVARIANT_NON_CONVERGENT`).
  - **Local-Draft Scope Only**: `L6` and `L7` never import `L4`; undo and remote replay bypass local business sealing by construction.

---

### `L3` (`src/l3-commands/`): Command Chains, Unified Removal Router & `CommandState` Output
- **Primary Exports**:
  - Read-only contract surface [`contracts.ts`](../src/l3-commands/contracts.ts) (`CommandStateSnapshot` consumed by `L9`)
  - `chainCommands(...handlers)` (polymorphic Enter chain: leading-table pre-paragraph insertion → standard paragraph split)
  - `routeSelectionRemoval(state, direction)` (cross-cell clear / two-step dynamic field select-then-delete / mixed-selection row deletion / standard range & cross-paragraph merge)
  - `evaluateCommandStates(state)`, `executeCommand(state, commandId, params)`
- **Core Invariant**: **Display Equals Execution (`evaluate ⇔ execute`)** — toolbar button availability and command execution share the exact same `evaluateCommandAdmission` decision function.

---

### `L6` & `L7` (`src/l6-history/` & `src/l7-collab/`): Inverse-Step History, Authoritative OT & Selective Undo
- **Primary Exports**:
  - `recordLocalHistoryTransaction`, `performUndo`, `performRedo`, `rebaseHistoryAcrossRemote`, `TimeTravelLog`
  - `AuthoritativeCollabServer`, `recordLocalCollabSteps`, `getSendableSteps`, `receiveAuthoritativeSteps`, `DeterministicNetworkSandbox`
- **Core Invariants**:
  - **No Full-Tree Snapshots**: History stores only inverse step chains plus normalized `selectionBefore` and `selectionComparisonKey`.
  - **Coalescing Identity Advancement**: Consecutive coalesced typing adopts the incoming `entryId`.
  - **Collaborative Selective Undo**: Remote steps trigger `rebaseHistoryAcrossRemote`, translating local undo inverse steps across the remote `Mapping` so Peer A's Undo reverts only Peer A's edits while preserving Peer B's concurrent changes.

---

### `L8` (`src/l8-layout/`): Dual-Tree `BreakToken` Pagination, 4-Level Incremental Early Exit & Hit-Testing
- **Primary Exports**:
  - `layoutDocument(doc, prevCompleteSnapshot, lastMapping) -> LayoutSnapshot`
  - `hitTestPagePoint(layout, pageIndex, x, y) -> HitTestResult`
  - `queryCaretGeometry(layout, pos, affinity) -> PageLocalCaretRect`
  - `src/l8-layout/bidi.ts` (UAX #9 visual reordering & split-caret affinity), `src/l8-layout/table-grid.ts` (2D `rowSpan`/`colSpan` grid solver & cross-page paginator), `src/l8-layout/header-footer.ts` (subflow layout & `linkToPrevious` inheritance)
- **Core Invariants**:
  - **Unidirectional Read-Only Dual Tree**: `PageBox -> LineBox -> InlineFragmentBox` reads `DocumentNode` without mutating model nodes or injecting synthetic empty lines.
  - **4-Level Incremental Acceleration**: (1) Paragraph-level `(ParagraphNode ===, width, pageStr, totalStr)` $O(1)$ line cache; (2) Float obstacle warm-start invalidating only obstacles intersecting `touchedRangeInOldDoc()`; (3) Page-level `incomingBreakKey` match + block `===` identity short-circuit reusing prior `PageBox` instances; (4) Bounded `{NUMPAGES}` feedback convergence (`MAX_LAYOUT_FEEDBACK_PASSES = 3`).
  - **Geometry-First Field Hit-Testing**: Clicking inside a dynamic field's bounding box resolves to `posFrom` (before the atom); clicking trailing whitespace to its right resolves to `posTo` (after the atom).

---

### `L9` & `L1` (`src/l9-view/` & `src/l1-input/`): Pure View Placement & Staged Input Pipeline
- **`L9` Pure View Projection**:
  - `computePageViewPlacements`: Implements whitespace cropping (`hidePageWhitespace`) via `canonicalVisibleBounds` and cumulative `displayOffsetY` without touching `L8` pagination.
  - `paintFormOfCaret`: Translates L8 caret geometry through L9 `PlacementStack` (`canonicalVisibleBounds` whitespace crop + `displayOffsetY`) into exact canvas screen coordinates without mutating model selection.
  - `projectToolbarViewModel`: Pure projection over `CommandStateSnapshot` with zero domain branching (enforced by AST guard `G-L9-NO-DOMAIN-BRANCH`).
- **`L1` Input & Session Orchestration**:
  - `executeInboundPastePipeline`: Five-stage clipboard pipeline (target writability admission → private-format fallback to HTML/plain text → magic-byte + 20 MB resource ledger → bidirectional bookmark/dependency reconciliation → single sealed transaction).
  - `stepFormatPainterStatechart`: Single deterministic `mode × normalizedEvent → transition` table eliminating pointer-capture races.
  - `HeaderFooterSubflowSessionManager`: Isolated editing sessions for header/footer subflows with automatic re-anchoring when upstream sections change.
