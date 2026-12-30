# 03. Architecture Decision Records (ADR-01 ~ ADR-12)

> Each ADR follows a three-part structure: **Intuitive Trap → Underlying Computer-Science / Geometry Invariant → Architectural Decision & Authoritative Location**.

---

### ADR-01: Flat Integer Token Addressing + `storedMarks` (Reject Path Tuples & Empty Text Leaves)
- **Intuitive Trap**: Represent caret positions as nested path tuples `{ paragraphIdx, runIdx, charOffset }` and insert zero-length `TextNode("")` leaves inside empty paragraphs or beside inline atoms to hold pending bold/italic formatting.
- **Underlying Invariant**: Path tuples leak representation equivalence — a single visual boundary can be written as `{ paragraph, 0 }`, `{ run, 0 }`, or `{ emptyLeaf, 0 }`. Every downstream module ends up branching on path shape, and retrofitting normalization breaks hundreds of call sites simultaneously.
- **Decision**: Keep a nested container tree, but collapse all addressing to a canonical integer `TokenPos` (open/close tags cost `1` token each; `resolvePos(doc, pos)` computes ancestor context on demand). Invariant G1 forbids zero-length `TextNode`s; pending marks live solely in `CanonicalSelection.storedMarks` (`src/l0-model/tree.ts`, `src/l2-selection/selection.ts`).

### ADR-02: Compile-Time Acyclic Hourglass DAG (Isolate `L6/L7` from `L3/L4` and `L9` from `L0`)
- **Intuitive Trap**: Mirror the conceptual `L1 → L2 → … → L9` pipeline directly in static `import` statements, or share a mutable god-object `EditorContext` across all layers.
- **Underlying Invariant**: (1) Hit-testing and vertical caret navigation depend on `L8` geometry, so a linear import chain inevitably creates an `L2 ↔ L8` dependency cycle; (2) if `L6` (History) or `L7` (Collab) can invoke `L4` (local business sealing), undo or remote replay will re-run section/table repair, mutating baseline coordinates and causing permanent collaborative divergence.
- **Decision**: Enforce an acyclic hourglass DAG via `.dependency-cruiser.cjs`: `l5-step` imports only `l0-model`; `l6-history` and `l7-collab` cannot import `l3-commands` or `l4-arbitration`; `l9-view` cannot import `l0/l2/l4/l5`; `l1-input` bridges `l8.hitTestPagePoint` and `l2.commitSelectionWrite` at the outer shell.

### ADR-03: Deterministic Bounded `sealTransaction` (Reject Unordered Post-Fixer Buses)
- **Intuitive Trap**: Expose an open-ended `registerPostFixer` / `normalizeNode` callback bus that loops until fixed point across all transactions, including remote and undo steps.
- **Underlying Invariant**: Unordered fixpoint callbacks can ping-pong indefinitely, and injecting synthetic helper nodes inside composite or remote transactions breaks the `StepMap` coordinate contract for callers holding pre-seal positions.
- **Decision**: `sealTransaction` runs exclusively on local drafts in a fixed topological order (`1. Marker settlement → 2. Structural repair capped at MAX_STRUCTURAL_PASSES = 2`, removing 0-row tables and ensuring a trailing editable paragraph after trailing tables or `section_break`s). Every repair emits an explicit `Step` appended to `Mapping`; non-convergence or schema failure rolls back atomically (`src/l4-arbitration/seal.ts`).

### ADR-04: First-Class `AnnotationTable` + Reversible `AnnotationStep` + 4-Step Cell Clear
- **Intuitive Trap**: Store `bookmarkStart` and `bookmarkEnd` as inline sentinel nodes inside paragraph child arrays, or clear table cells via naive `block-remove`.
- **Underlying Invariant**: Any `ReplaceStep` spanning across paragraph or table-cell boundaries can slice off one sentinel while leaving its partner orphaned, violating paired-interval integrity.
- **Decision**: Promote paired spans to a versioned `AnnotationTable`. Routine edits shift endpoints via `StepMap(assoc = -1)`; destructive removals run `settleRemovalMarkers` according to `spec/marker-settlement.json` to emit reversible `AnnotationStep`s; clearing cells follows the invariant 4-step sequence (insert fresh empty `<p>` → migrate surviving cross-boundary endpoints → remove old children) (`src/l4-arbitration/marker-settlement.ts`).

### ADR-05: Strict `preserve-left` Paragraph Splitting & Native Forward `section_break` Blocks
- **Intuitive Trap**: Parasitize section properties onto section-ending paragraphs (requiring backward carrier scanning, empty-carrier exemptions, and terminal-paragraph promotion), or flip low-level paragraph splitting to `preserve-right`.
- **Underlying Invariant**: Tree-slice splitting naturally preserves the left open container's identity; flipping to `preserve-right` breaks cursor/annotation anchoring, while hiding section breaks on paragraphs forces scattered carrier workarounds across commands, seal, and layout.
- **Decision**: `replaceDoc` strictly enforces `preserve-left`; `doc.attrs.sectionProps` always governs Section 0, and each explicit `section_break` block opens a new section carrying its own `attrs.sectionProps`. `insert_section_break` splits the paragraph and inserts a `section_break` block in a single atomic `ReplaceStep`, eliminating backward carrier scans and terminal promotion (`src/l5-step/slice-replace.ts`, `src/l3-commands/commands.ts`, `src/l8-layout/layout-engine.ts`).

### ADR-06: Geometry-First Hit-Testing & Two-Step Deletion for Dynamic Fields (`{PAGE}` / `{NUMPAGES}`)
- **Intuitive Trap**: Allow the caret inside layout-computed field text runs, or snap all hits near a trailing field unconditionally to `posFrom`.
- **Underlying Invariant**: Typing inside a computed field writes characters into model storage that the next layout pass immediately overwrites (silent keystroke loss); conversely, snapping all trailing-line clicks to `posFrom` makes it impossible to place the caret after a field at line end.
- **Decision**: Register dynamic fields in `spec/element-behaviors.json` as indivisible `1`-token atoms with `twoStepDelete: true`. `hitTestPagePoint` inspects the rendered fragment bounding box: interior clicks resolve to `posFrom`, while clicks in trailing whitespace to the right resolve to `posTo` (`src/l8-layout/index.ts`).

### ADR-07: Pure View-Layer Whitespace Cropping (`L9 PageViewPlacement`)
- **Intuitive Trap**: Shrink `L8` page heights or synthesize a second "folded" layout snapshot when the user hides page margins/whitespace.
- **Underlying Invariant**: Mutating layout page heights alters line breaks, page counts, and print fidelity; shrinking rendered heights without tracking cumulative vertical offsets breaks screen-to-page coordinate inversion.
- **Decision**: Keep `L8` `LayoutSnapshot` immutable; `L9 computePageViewPlacements` crops non-final pages to `canonicalVisibleBounds` (last visible line bottom) and accumulates `displayOffsetY`, sharing one exact transform for both painting and pointer inverse-mapping (`src/l9-view/index.ts`).

### ADR-08: `BreakToken` Pure Pagination + Float Warm-Start + `PageBox ===` Early-Exit Reuse
- **Intuitive Trap**: Model documents as a flat 1D element array, or clear all floating-obstacle collision caches on every edit regardless of locality.
- **Underlying Invariant**: Flat 1D arrays cannot represent nested 2D merged tables or structured section OT cleanly; clearing all float caches forces full-document multi-pass reflow on every keystroke, turning 100-page editing into multi-second stalls.
- **Decision**: Use pure-function `BreakToken` pagination supporting cross-page paragraph and 2D table splitting (with read-only repeating header slices). Invalidate only float obstacles intersecting `Mapping.touchedRangeInOldDoc()`; when `incomingBreakKey` matches and subsequent blocks satisfy `===`, short-circuit and reuse prior `PageBox` instances. Cap `{NUMPAGES}` feedback convergence at 3 passes (`src/l8-layout/index.ts`).

### ADR-09: Five-Stage Clipboard Pipeline with Graceful Fallback & Pre-AST Magic-Byte Ledger
- **Intuitive Trap**: Treat private clipboard JSON as a hard-fail single channel, upload/rewrite image references after AST insertion, or run background retry state machines for unresolved media.
- **Underlying Invariant**: Strict private-format gating blocks cross-version paste; post-AST reference rewriting leaks unresolved handles into persistence; retry loops introduce race conditions and duplicate writes.
- **Decision**: `executeInboundPastePipeline` executes five deterministic stages: (1) target writability admission → (2) private JSON falls back cleanly to `text/html` (`parse5`) or `text/plain` → (3) pre-AST magic-byte & 20 MB resource ledger (corrupt overwrite preserves original; corrupt insert writes failure placeholder) → (4) bidirectional bookmark/dependency reconciliation → (5) single sealed transaction (`src/l1-input/clipboard-staging.ts`).

### ADR-10: Authoritative Sequence OT Rebase + Selective Undo (Avoid Dual-Tree CRDT Bridges)
- **Intuitive Trap**: Maintain a separate CRDT document tree (`Editor AST <-> CRDT XmlTree`) synchronized via a mutation bridge.
- **Underlying Invariant**: Dual-tree bridges double memory overhead and invite drift; without an authority validating strong table/section invariants at sequence time, concurrent structural operations (e.g., delete last row + merge cells) can merge into invalid 0-row tables.
- **Decision**: Sequence edits through an authoritative versioned OT model (`AuthoritativeCollabServer` / `BroadcastSequencerCore`) that enforces `validateDocumentInvariants`, embed Peritext-style `assoc = ±1` interval affinity in `StepMap`, and rebase local undo stacks via `rebaseHistoryAcrossRemote` for exact selective undo (`src/l7-collab/index.ts`, `src/l6-history/index.ts`).

### ADR-11: Unidirectional `CommandStateSnapshot` UI Projection & Single-Table Interaction Statecharts
- **Intuitive Trap**: Let toolbar components inspect raw selection/node fields with inline `if` statements to compute enabled/active states, or scatter pointer-capture logic for Format Painter across toolbar, canvas, and table handlers.
- **Underlying Invariant**: Duplicating admission predicates in UI components causes toolbar enablement to diverge from command execution (buttons appear enabled then fail, or disable erroneously); distributed pointer handlers race on `lostpointercapture`.
- **Decision**: `L9` consumes only `CommandStateSnapshot` (enforced by AST guard `G-L9-NO-DOMAIN-BRANCH`); Format Painter transitions live in one pure statechart table `stepFormatPainterStatechart` (`src/l9-view/index.ts`, `src/l1-input/format-painter.ts`).

### ADR-12: Compiler-Enforced Pokayoke, Mature Graph Tools & Mutation/Property Falsification
- **Intuitive Trap**: Build massive custom regex/alias-tracking linters to police architecture rules, while writing happy-path-only unit tests in the same context as the implementation.
- **Underlying Invariant**: Ad-hoc static alias analyzers are brittle, slow, and easily bypassed; tautological happy-path tests create false confidence ("fake green").
- **Decision**: (1) Use Branded Types so gate bypasses fail `tsc`; (2) delegate DAG enforcement to `dependency-cruiser` and keep `scripts/arch-ast-guard.ts` compact with negative injection self-tests; (3) verify semantics with an independent Oracle + `fast-check` shrinking, multi-peer DST, `StrykerJS` mutation testing, `dv` fork scanning, and real-browser Playwright 3-way invariants.
