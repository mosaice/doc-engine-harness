# 02. Capability Ownership Matrix & Cross-Layer Trace Cards

> This document answers a single operational question for contributors: **when adding or modifying an editing rule, which layer is its sole authoritative owner?**
> Every domain is partitioned cleanly across declarative specs (`spec/`), algebraic/geometric mechanisms (`L0`/`L5`/`L8`), intent routing (`L3`), admission & transaction sealing (`L4`), pure view projection (`L9`), and input/session staging (`L1`).

---

## 1. Ten-Domain Capability Ownership Matrix

| Domain | `spec/` Declarative Source | `L0` Model & `L5` Algebraic Waist | `L2` Selection & `L3` Command Routing | `L4` Admission & `sealTransaction` | `L8` Dual-Tree Layout & `L9` View Projection | `L1` Input Staging & Session Statecharts |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **01. Architecture Governance & Anti-Fork** | Commands, element behaviors, denial codes JSON | Branded types block unvalidated construction | `CommandStateSnapshot` single read contract | Fail-closed atomic rollback on invariant failure | `L9` physically isolated from `L0/L2/L4/L5` | `depcruise` + AST guard + `check-no-lore` + `dv` |
| **02. Selection, Caret & Focus** | `caretStop`, `soleRangeFormsNodeSelection` | Flat integer token addressing + G1 (no empty text leaves) | `commitSelectionWrite` sole gate; `FocusOwnerStatechart` | Selection mapped & converged at end of `seal` | `queryCaretGeometry` soft-wrap `affinity` disambiguation | Pointer coordinates mapped via `L9 → L8 hitTest` |
| **03. Deletion, Replacement & Markers** | `marker-settlement.json` (bookmark/comment rules) | `ReplaceStep` + `AnnotationStep` + `StepMap(assoc)` | `routeSelectionRemoval` unified Backspace/Delete/Cut router | `settleRemovalMarkers` + 4-step cell clear sequence | Untouched blocks keep `===` for layout cache hits | UTF-8 ↔ UTF-16 conversion isolated at FFI boundary |
| **04. Clipboard Pipeline** | Denial codes & capability admission matrix | `Slice` open-depth tree stitching | Paste routes through unified replacement seam | Pre-flight writability check; bookmark/dependency reconciliation | Single sealed transaction → single layout pass | `executeInboundPastePipeline` (private format degrades cleanly to HTML/text) |
| **05. Sections, Pagination & Whitespace Crop** | `SECTION_BREAK_INSIDE_TABLE_FORBIDDEN` | `ParagraphAttrs.sectionProps` + root `sectionProps`; `isBodySectionBoundaryCarrier` | Section break routes exclusively via `paragraph-split` (`preserve-left`) | Stage 3 section-property promotion (local drafts only) | Carrier excluded from list numbering & line height; `PageViewPlacement` pure view crop | Page-gap double-click toggles `ViewPreferences` only |
| **06. Header/Footer Subflows & Dynamic Fields** | `page_number` / `num_pages` (`layoutFeedback`, `twoStepDelete`) | Inline atoms occupy `1` token with no interior caret stop | Adjacent Backspace/Delete executes two-step select-then-delete | Protects computed field interiors from text insertion | `hitTestPagePoint` resolves interior hits to `posFrom`, right whitespace to `posTo`; bounded convergence | Margin-band double-click enters isolated subflow session; `effect: "document_mutation"` restores focus |
| **07. Watermarks & OOXML/VML Anti-Corruption** | `ooxml-vml-anticorruption.json` supported forms & anchor rules | Section/document decoration metadata outside body flow | Atomic section decoration replacement command | Strict geometry validation (rejects corrupt boxes rather than fabricating) | Rendered as read-only page background decoration layer | Evicted `src/adapters/ooxml-dialect/` normalizes VML/anchor variants on ingress |
| **08. Images & Media Resources** | Magic-byte MIME table & 20 MB unified cap | `inline_image` atom + `floatingObstacles` anchor metadata | Single-image range upgrades to `NodeSelection` | Overwrite-bad-image rejects & preserves original; insert-bad-image writes failure placeholder | Float obstacle warm-start invalidates only dirty-range intersections | Pre-AST resource ledger with magic-byte validation |
| **09. BiDi, Format Painter, Tables & UI** | `bidi-direction.json`, command catalog | `Table`/`Row`/`Cell` containers & orientation dimension swap | Cross-cell drag upgrades to `CellSelection`; delete clears cells | Stage 2 removes 0-row tables & guarantees trailing paragraph | `BreakToken` splits 2D `rowSpan`/`colSpan` tables + repeating headers; UAX #9 visual caret | `stepFormatPainterStatechart` single deterministic transition table |
| **10. Incremental Performance & Collab** | `performance-budgets.json` & tiered risk prefixes | Untouched subtrees preserve strict `===` identity | $O(1)$ hot-path reads; heavy queries off keystroke path | Structural post-repair capped at `2` passes | Line cache + float warm-start + `PageBox ===` early-exit reuse | IME composition isolated from history and collab queues until `compositionend` |

---

## 2. Six End-to-End Cross-Layer Trace Cards

### Trace Card A: Cross-Cell Selection Clear & Zero-Dangling Bookmarks
1. **`L2`**: Dragging from Row 1 Cell 1 to Row 2 Cell 2 causes `commitSelectionWrite` to upgrade the selection into a polymorphic `CellSelection(cellPositions)`.
2. **`L3`**: Pressing `Delete` hits the `table_cells_clear` branch in `routeSelectionRemoval` (never removing `TableCell` structural wrappers directly).
3. **`L4`**: In reverse document order, each cell runs `buildCellClearFourStepPlan`: (1) insert a fresh empty `<p></p>` after old children → (2) migrate surviving boundary-crossing bookmark endpoints into the new empty paragraph and drop fully covered non-empty markers → (3) delete the old children. `sealTransaction` verifies zero dangling intervals.
4. **`L5` → `L6`/`L7`**: All `ReplaceStep` + `AnnotationStep` operations commit as one `SealedTransaction`; a single `Mod+Z` restores both cell text and original bookmark spans.

### Trace Card B: Dynamic `{PAGE}` / `{NUMPAGES}` Hit-Testing & Two-Step Deletion
1. **`L9` → `L8`**: A canvas click `(screenX, screenY)` passes through `screenPointToPageLocal` (inverting any whitespace crop offset) into `hitTestPagePoint`:
   - Hitting inside the rendered numeral box snaps to `frag.posFrom` (before the atom).
   - Hitting trailing whitespace to the right of the numeral resolves to `frag.posTo` (after the atom).
2. **`L2` & `L0`**: Because `page_number` and `num_pages` have size `1` with `caretStop: false` internally, characters can never be typed inside computed layout output.
3. **`L3`**: Pressing `Backspace` immediately after the atom triggers `two_step_field_select` on the first press (selecting `[pos - 1, pos]`) and `range_remove` on the second press.

### Trace Card C: Section Break Split, Collapsed Carrier Caret & Whitespace Cropping
1. **`L3`**: `insert_section_break` routes exclusively through `paragraph-split`: the left paragraph retains its original `id` (`preserve-left`) and carries the preceding section's `sectionProps`, while the right paragraph begins the new section (rejected inside tables with `SECTION_BREAK_INSIDE_TABLE_FORBIDDEN`).
2. **`L8`**: When the left paragraph is an empty boundary carrier, `isBodySectionBoundaryCarrier` suppresses list numbering and synthetic line height, records a collapsed anchor in `PageBox.collapsedCarriers`, and forces a page break into the new section.
3. **`L9`**: Toggling `hidePageWhitespace` updates only `computePageViewPlacements` (`canonicalVisibleBounds` + cumulative `displayOffsetY`) without re-running `L8`; page breaks and total page count remain invariant.

### Trace Card D: Page-1 Edit in a 100+ Page Document → `L8` Early Exit & `PageBox ===` Reuse
1. **`L5`**: Typing one character in Page 1's first paragraph rebuilds only that paragraph; paragraphs `2..N` retain exact object identity (`===`) alongside `Mapping([from, 0, 1])`.
2. **`L8`**:
   - `touchedRangeInOldDoc()` scopes float-obstacle invalidation strictly to Page 1 (downstream floats stay warm).
   - Unchanged paragraphs on Page 1 hit the $O(1)$ paragraph line cache.
   - Upon entering Page 2, `incomingBreakKey` matches the previous snapshot and subsequent blocks satisfy `===`, so pagination short-circuits and reuses existing `PageBox` references (`newLayout.pages[1] === oldLayout.pages[1]`).

### Trace Card E: Five-Stage Clipboard Fallback & Pre-AST Resource Ledger
1. **`L1 → L4` Pre-Flight Admission**: Pasting into a read-only document fails immediately at Stage 1 with `READ_ONLY_DOCUMENT` before any parsing or media processing.
2. **`L1` Carrier Fallback**: Corrupt or incompatible `privateJson` records a degradation note and falls back seamlessly to sanitized `text/html` (`parse5`) or `text/plain`.
3. **`L1` Magic-Byte Ledger**: Before AST construction, media payloads are validated by file magic bytes (`PNG`/`JPEG`/`GIF`/`SVG`) and the 20 MB cap. Corrupt replacement payloads reject and preserve the existing image; corrupt new inserts emit a structured failure placeholder.

### Trace Card F: Concurrent OT Rebase & Collaborative Selective Undo
1. Peer A inserts `"A"` at paragraph start (`unconfirmed = [Replace(1..1, "A")]`; local undo stack pushes inverse `Replace(1..2, "")`).
2. The authority sequences Peer B's concurrent insertion `"B"` at paragraph end first. When Peer A receives Peer B's authoritative step:
   - `L7 receiveAuthoritativeSteps` rolls back local `"A"` to the common baseline, applies `"B"`, and rebases `"A"` across `"B"`'s `Mapping`.
   - `L6 rebaseHistoryAcrossRemote` translates Peer A's local undo inverse step across the same remote `Mapping`.
3. When Peer A triggers `Mod+Z`, only `"A"` is undone while `"B"` remains untouched, and both peers converge to identical state.
