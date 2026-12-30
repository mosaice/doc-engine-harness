# 04. Open-Source Editor Architecture Comparison & Feasibility Review

> This document summarizes the architectural trade-off matrix across eight widely used open-source document/rich-text engines and validates how `doc-engine-harness`'s 9-layer acyclic hourglass DAG resolves their primary structural seams.

---

## 1. Eight-Engine Trade-Off Matrix

| Reference Engine | Core Strengths Adopted | Known Structural Limitations Avoided | How `doc-engine-harness` Adapts It |
| :--- | :--- | :--- | :--- |
| **ProseMirror** | Flat integer token addressing, `ResolvedPos`, closed `Step + StepMap(assoc)` algebraic waist, and minimal centralized OT `collab`. | (1) Relies on browser `contenteditable` DOM layout without native pagination, columns, or floating wrap obstacles;<br>(2) Flat `Mark[]` cannot cleanly model cross-paragraph/cross-table paired zero-width spans (bookmarks/comments), and inline sentinel nodes are easily orphaned by `ReplaceStep`. | Adopts integer token addressing and the `Step`/`StepMap` hourglass waist; replaces DOM layout with `L8` dual-tree pagination; adds first-class versioned `AnnotationTable + AnnotationStep`. |
| **CKEditor 5** | Explicit model/view separation, `Command.isEnabled` single-source UI projection, and centralized post-transaction repair. | (1) Heavy operation algebra matrix;<br>(2) Unordered `registerPostFixer` callback buses risk fixpoint oscillation and can break coordinate mappings during undo/remote replay. | Adopts `CommandStateSnapshot` projection; narrows post-fixers into a **deterministic 2-stage `sealTransaction` (hard cap: 2 structural passes)** and disconnects `L6/L7` from `L4` at compile time. |
| **Slate.js** | Intuitive nested JSON tree for rapid prototyping. | Raw `Path (number[])` tuples leak equivalent boundary representations across call sites; mutable multi-pass `normalizeNode` loops degrade performance and complicate collaboration; tight DOM selection coupling. | Rejects raw `Path[]` coordinates in favor of canonical `TokenPos` + `CanonicalSelection`; rejects mutable in-place tree normalization. |
| **Lexical** *(Meta)* | Lightweight node identity and dirty tracking suited to local caching. | Relies on state-tree diffing rather than explicit reversible `StepMap` algebra; collaboration depends on an external `Yjs` dual-tree bridge with weaker structural table/section invariants. | Adopts untouched-subtree reference identity (`===` preserved across `L5` steps) while retaining explicit reversible `Step` algebra for history, OT, and incremental layout. |
| **LibreOffice Writer** | Gold-standard Word-compatible dual-tree separation (`SwNodes` content tree × `SwFrame` layout tree), cross-page frame splitting, and float anchoring. | Mutable bidirectional C++ pointer graphs (`InvalidatePos()` / `Calc()`) make float collisions and cross-page containers prone to multi-page oscillation cycles. | Adopts dual-tree ownership boundaries and explicit forward `section_break` blocks, implemented with immutable pure-function pagination and bounded convergence caps. |
| **Chromium LayoutNG** | Pure `ConstraintSpace → PhysicalFragment + BreakToken` pipeline with closed continuation tokens ideal for caching. | In JS/TS runtimes, allocating fresh box trees on every keystroke without structural sharing causes noticeable GC pressure on long documents. | Combines pure `BreakToken` pagination with **two-level structural sharing (paragraph `===` line cache + page-level `incomingBreakKey` early-exit `PageBox ===` reuse)**. |
| **canvas-editor** | Proves Canvas 2D + hidden `<textarea>` IME proxy for responsive CJK composition and paged preview. | Stores document content in a flat 1D element array (`IElement[]`), which breaks down under nested 2D merged tables, multi-section headers/footers, and structural OT. | Rejects 1D flat document models; adopts Canvas 2D + hidden `<textarea>` IME/clipboard bridging strictly in the replaceable `host/` shell. |
| **Yjs / Loro / Peritext** | Strong P2P eventual consistency; Peritext formalizes left/right boundary affinity for rich-text formatting intervals. | `Editor AST <-> CRDT Tree` bridges double memory and risk tree drift; without authority-time invariant checks, concurrent structural table edits can merge into illegal 0-row tables. | Uses **authoritative sequence OT rebase** enforcing `validateDocumentInvariants` at sequence time, while internalizing Peritext-style `assoc = ±1` affinity in `StepMap`. |

---

## 2. Feasibility Review: Six Structural Decoupling Mechanisms

1. **Breaking the Linear `L1 → L9` Import Illusion → Acyclic Hourglass DAG**
   - A naive linear import chain creates circular imports between `L2` (selection) and `L5` (model/steps) as well as `L2` and `L8` (geometry hit-testing).
   - **Resolution**: Extract side-effect-free `spec/ + l0-model`; restrict `l5-step` to `l0-model`; restrict `l8-layout` to `l0-model + l5-step` exposing read-only `hitTestPagePoint`; compose `l8` hit-testing with `l2.commitSelectionWrite` in outer `l1-input`. `dependency-cruiser` enforces **0 circular dependencies**.
2. **Compile-Time Isolation of History & Collaboration from Local Business Sealing**
   - `.dependency-cruiser.cjs` forbids `l6-history` and `l7-collab` from importing `l3-commands` or `l4-arbitration`, eliminating accidental double-sealing during undo or remote replay.
3. **Orphan-Free Cross-Container Paired Markers**
   - Storing bookmark and comment spans in `AnnotationTable` with `spec/marker-settlement.json` and the 4-step cell-clear sequence guarantees paired endpoint integrity across arbitrary cross-block and cross-cell deletions.
4. **Section-Signature-Aware `BreakToken` Early Exit**
   - `incomingBreakKey` explicitly encodes `sectionSignature` (orientation, page dimensions, margins, header/footer digests), ensuring orientation changes invalidate affected pages accurately while local body typing reuses downstream `PageBox` references via `===`.
5. **Exact Accounting Between Unconfirmed OT Steps & Coalesced History Entries**
   - Unconfirmed collaborative step batches update their `historyEntryId` only when `recordLocalHistoryTransaction` actually coalesces (stack length unchanged), preserving per-burst selective undo after cursor movement and concurrent OT rebasing.
6. **Deep Modules Over Speculative Abstraction**
   - Each layer consists of 1–3 high-cohesion pure modules with zero third-party runtime dependencies in `src/l0-model`–`src/l9-view`, verified by Branded Types, `fast-check` shrinking against an independent Oracle, multi-peer DST, `StrykerJS` mutation testing, and real-browser Playwright invariants.
