# doc-engine-harness

**A Word-grade paged presentation document engine, pluggable codec/transport SDK, interactive visual Architecture Lab, and self-verifying Harness.**

Built on a **9-layer runtime pipeline × compile-time acyclic hourglass DAG** with zero third-party runtime dependencies in the core (`src/l0-model` through `src/l9-view`), `doc-engine-harness` separates immutable algebraic document state, deterministic layout pagination, pure view projection, and browser host bindings behind strict compiler-enforced boundaries.

---

## 1. What This Repository Delivers

### A. Paged Presentation Editor v0.1 (`Editor Mode`)

Run `pnpm dev` to launch the full paged document editor directly in your browser:

- **Virtualized Multi-Page HiDPI Canvas Pool**: Renders long multi-page documents (the `stress_167_floats` corpus paginates to **88 pages** under the real-browser proportional `CanvasTextMeasurer`, and **109 pages** under the deterministic Node benchmark measurer) using a bounded pool of HiDPI (`dpr=2`) `<canvas>` elements (`<= 10` mounted canvases in DOM, clamped to `3..10`, each within hardware texture limits) instead of allocating one canvas per page or a single giant backing buffer.
- **2D Cross-Page Tables with `rowSpan`/`colSpan` & Repeated Headers**: Pure-function `BreakToken` pagination splits multi-page tables across page boundaries while projecting read-only repeating header slices onto continuation pages.
- **Multi-Section Portrait / Landscape Layouts**: Section boundaries (`preserve-left` paragraph split) carry independent page dimensions, orientation, and margins; empty section-boundary carriers collapse out of line height and list numbering.
- **Isolated Header / Footer Subflows**: Double-click any page's top or bottom margin band to enter an isolated header/footer editing session with `linkToPrevious` inheritance and live `{PAGE}` / `{NUMPAGES}` convergence.
- **Draggable Floating Wrap Obstacles**: Insert and drag floating boxes with live text-wrap reflow and single-step `Mod+Z` undo.
- **Dynamic `{PAGE}` / `{NUMPAGES}` Pills with Two-Step Delete Guard**: Modeled as `1`-token immutable atoms so caret placement cannot enter computed text; Backspace selects the pill on the first press and deletes it cleanly on the second.
- **Cross-Block / Cross-Cell Annotations & Bookmarks**: Versioned `AnnotationTable` intervals paired with reversible `AnnotationStep` operations and four-step cell-clear settlement so cross-cell deletion never leaves dangling endpoints.
- **CJK IME Composition & Rich HTML / Markdown Clipboard**: Hidden `<textarea>` proxy isolates IME pre-edit composition from history/collab until `compositionend`; five-stage clipboard staging supports `.docjson`, sanitized HTML (`parse5`), and GFM Markdown (`remark-parse` / `remark-stringify`) with magic-byte resource checks and 20 MB caps.
- **Zero-Backend Multi-Tab Real-Time OT Sync & Selective Undo**: Open two or more tabs on the same URL to collaborate live via `BroadcastChannel` + Web Locks leader election, late-join `SNAPSHOT` catch-up, automatic leader failover, and local selective undo that never reverts remote collaborators' edits.

### B. Interactive Visual `Architecture Lab`

Switch the top-bar toggle to **Architecture Lab** to inspect the engine internals live while editing:

1. **Docked X-Ray Inspector (`arch-view-xray`)**:
   - **L4 / L5 Narrow-Waist Inspector**: Inspect every sealed transaction's `L4` admission & 3-stage `sealTransaction` summary alongside its algebraic `L5` steps (`ReplaceStep`, `AttrStep`, `MarkStep`, `AnnotationStep`).
   - **`PageBox ===` Early-Exit Convergence Heatmap**: Load the `stress_167_floats` corpus (88 pages real-browser proportional measurement / 109 pages under the Node deterministic benchmark) and type on Page 1 to watch Page 1 reflow while suffix pages short-circuit with `===` reference reuse; click any heatmap cell to jump straight to that page.
   - **Canvas Layout Overlays**: Toggle 5 live geometric overlays (`showPageReuseBadges`, `showLineBoxes`, `showFloatObstacles`, `showDynamicAtoms`, `showSubflowRegions`) directly on the paged canvas.
   - **Read-Only L6 Step Time-Travel**: Scrub backward and forward through the inverse-step delta log with zero full-tree cloning; edits are blocked while scrubbing and resume seamlessly when returning to live.
2. **Side-by-Side Dual-Canvas OT Flight-Queue Lab (`arch-view-dual-ot`)**:
   - Trigger deterministic conflict presets (`concurrent_format_and_insert`, `concurrent_edit_selective_undo`), inspect queued in-flight packets, deliver packets out of order or flush all, inspect the OT rebase diff log, and verify selective undo convergence across Peer A and Peer B.

---

## 2. Architecture Topology: 9-Layer Runtime Loop × Acyclic Hourglass DAG

Runtime data flows in a unidirectional loop (`L1 → L2/L3 → L4 → L5 → L6/L7/L8 → L9`), while compile-time module imports are locked into an **acyclic hourglass DAG** enforced by [`.dependency-cruiser.cjs`](.dependency-cruiser.cjs):

```mermaid
flowchart BT
    SPEC["spec/*.json<br/>Single Source of Truth: Elements · Markers · Commands & Denials"] --> L0["src/l0-model<br/>Immutable Tree · Flat Token Addressing · Versioned AnnotationTable"]
    L0 --> L5["src/l5-step<br/>Narrow Algebraic Waist: Replace / Attr / Mark / AnnotationStep + StepMap"]
    L0 --> L2["src/l2-selection<br/>ResolvedPos · Branded CanonicalSelection · commitSelectionWrite Gate"]
    L5 --> L2

    L2 --> L6["src/l6-history<br/>Inverse-Step Stack · Coalescing Identity · Collaborative Selective Undo"]
    L5 --> L6
    L2 --> L7["src/l7-collab<br/>Authoritative OT Rebase · Structural Invariant Gate"]
    L5 --> L7

    L2 --> L4["src/l4-arbitration<br/>Command Admission · 3-Stage Bounded sealTransaction"]
    L5 --> L4
    L4 --> L3["src/l3-commands<br/>Command Chains · routeSelectionRemoval · CommandStateSnapshot"]

    L0 --> L8["src/l8-layout<br/>BreakToken Dual-Tree Pagination · Float Warm-Start · PageBox === Early Exit"]
    L5 --> L8

    L8 --> L9["src/l9-view<br/>PageViewPlacement Whitespace Crop · paintFormOf · Read-Only Toolbar VM"]
    L3 -.->|"Read-only contracts.ts only"| L9

    L8 --> L1["src/l1-input<br/>Pointer+hitTest · IME Isolation · 5-Stage Clipboard · Format Painter"]
    L3 --> L1
    L6 --> L1
    L7 --> L1
    L9 --> L1
```

Key architectural invariants:
- **`L5` is a pure algebraic waist**: Depends only on `L0`; knows nothing about selections, commands, layout, or DOM.
- **`L6` (History) and `L7` (Collab) cannot import `L3` or `L4`**: Undo and remote OT replay are structurally prevented from re-running local business admission or section sealing.
- **`L9` (View) cannot import `L0`, `L2`, `L4`, or `L5`**: UI components consume only `LayoutSnapshot` and `CommandStateSnapshot`.

---

## 3. Pluggable Extension Architecture

### Embed the Editor (`mountEditor`)

```ts
import { mountEditor } from "./host/index.ts";
import { createDocument, createParagraph, createText } from "./src/l0-model/index.ts";

const editor = mountEditor(document.getElementById("editor-root")!, {
  initialDoc: createDocument([createParagraph([createText("Hello, paged world.")])]),
  clientId: "client-local-1",
  onChange: () => {
    const states = editor.getCommandStates();
    // Drive any framework toolbar strictly from CommandStateSnapshot
    console.log("Bold enabled:", states.toggle_bold.enabled);
  },
});
```

### Implement a Custom `DocumentCodec<TRaw>`

Built-in codecs include `CanonicalJsonCodec` (`.docjson`), `MarkdownCodec` (`remark-parse` + `remark-gfm` + `remark-stringify`), and `HtmlClipboardCodec` (`parse5`). Implement `DocumentCodec<TRaw>` to add any custom format:

```ts
import type { CanonicalDocBundle, DocumentCodec } from "./src/adapters/codecs/index.ts";
import { createDocument, createParagraph, createText } from "./src/l0-model/index.ts";

export const PlainTextCodec: DocumentCodec<string> = {
  formatId: "plain-text",
  label: "Plain Text (.txt)",
  fileExtension: ".txt",
  mimeType: "text/plain",
  serialize(bundle: CanonicalDocBundle): string {
    return bundle.doc.children
      .map((block) =>
        block.kind === "paragraph"
          ? block.children.map((c) => (c.kind === "text" ? c.text : "")).join("")
          : "",
      )
      .join("\n");
  },
  deserialize(raw: string): CanonicalDocBundle {
    const paragraphs = raw.split(/\r?\n/).map((line) => createParagraph([createText(line)]));
    return {
      doc: createDocument(paragraphs.length > 0 ? paragraphs : [createParagraph([createText("")])]),
      annotations: [],
      subflows: { sections: [{}] },
    };
  },
};
```

### Plug In a Custom Sync Transport

The multi-tab OT sequencer (`BroadcastSequencerCore` in `src/adapters/transports/broadcast-sequencer.ts`) is transport-agnostic and accepts any `RawBrowserBroadcastBus` + `AsyncLockLeaseProvider` (e.g., WebSockets, WebRTC DataChannel, or SharedWorker):

```ts
import type { AsyncLockLeaseProvider, RawBrowserBroadcastBus } from "./host/types.ts";

export function createWebSocketBus(socket: WebSocket): RawBrowserBroadcastBus {
  const listeners = new Set<(msg: unknown) => void>();
  socket.addEventListener("message", (event) => {
    const parsed: unknown = JSON.parse(String(event.data));
    for (const listener of listeners) listener(parsed);
  });
  return {
    postMessage: (msg) => socket.send(JSON.stringify(msg)),
    subscribe: (handler) => {
      listeners.add(handler);
      return () => listeners.delete(handler);
    },
    close: () => socket.close(),
  };
}

export const ServerAuthorityLease: AsyncLockLeaseProvider = {
  tryAcquire: () => () => {},
};
```

See [`docs/05-extension-and-harness-guide.md`](docs/05-extension-and-harness-guide.md) for complete codec, transport, and host lifecycle recipes.

---

## 4. Self-Verifying & Self-Repairing Harness Standard

### Tiered Quality Gates

```sh
pnpm install

# L0 (~2s): Biome + tsc --noEmit + dependency-cruiser DAG + AST guard
pnpm gate:fast

# L1 (~8s): L0 + unit/adversarial + fast-check Oracle PBT + multi-peer DST + capability-test check
pnpm gate

# L2 (deep): L1 high-iteration DST + guardrail self-tests + Stryker mutation + dv fork scan
pnpm gate:deep

# Real-browser Playwright verification (headless Chromium, dpr=2, zero waitForTimeout)
pnpm exec playwright test --grep @smoke
pnpm exec playwright test

# Lore & E2E flake-sleep gate (< 200ms)
node scripts/check-no-lore.ts

# Launch interactive Paged Editor & Architecture Lab
pnpm dev
```

### Anti-Fake-Green Playwright 3-Way Invariants

End-to-end tests in `e2e/` never mock the canvas or rely on arbitrary sleeps (`waitForTimeout` is statically banned by `scripts/check-no-lore.ts`). Instead, they enforce:
1. **Virtualization & Composited Pixel Sanity**: Bounded mounted `<canvas>` count (`<= 10`), hardware-safe canvas height (`<= 16384` at `dpr=2`), exact real-browser page count for `stress_167_floats` (`88`), DOM stacking/occlusion checks (`document.elementsFromPoint` over page centers must hit the visible `<canvas>`, never an opaque `page-frame-*` backdrop), and **composited screenshot** verification: Playwright captures a real `page.screenshot({ clip })` PNG of the page region, decodes it in Node (`node:zlib`, `e2e/png-probe.ts`) and asserts real dark text-ink pixels exist in the composited output (a blank white page fails).
2. **3-Way Triangle Invariant**: Query layout caret screen coordinates (`getCaretScreenRect`) → dispatch physical `page.mouse.click` → verify hidden `<textarea>` retains focus, `CanonicalSelection` lands at the exact token position, and physical `page.keyboard.type` mutates the document at that exact position.
3. **Closed-Loop Agent Self-Repair Diagnostics**: On any Playwright test failure, `e2e/fixtures.ts` and `e2e/harness-diagnostic-reporter.ts` automatically capture:
   - `test-results/agent-diagnostics/<test-slug>/failure-tab-0.png` (and `failure-tab-N.png` for multi-tab tests), and
   - `test-results/agent-diagnostics/<test-slug>/report.json` — strictly bounded to **`<= 30 KB`** (`30,720` bytes) with `viewportAndMode`, `mountedCanvases`, `coordinateProbe`, `visibleLayoutSlice` (max 5 visible pages), `recentTransactions` (last 8), `collabStatus`, and `consoleAndPageErrors`.

An AI agent reads `report.json` + `failure-tab-0.png` directly to diagnose coordinate mismatches, focus drops, blank-canvas regressions, or OT divergence without drowning its context window in megabyte DOM dumps. The `<= 30 KB` bound is measured on the **actual on-disk pretty-printed file**, not a compact preview.

### Mutation Testing Scope (Stryker)

`stryker.config.json` intentionally mutates a bounded set of 6 kernel files (`src/l5-step/step-map.ts`, `src/l4-arbitration/admission.ts`, `src/l4-arbitration/seal.ts`, `src/l4-arbitration/marker-settlement.ts`, `src/l2-selection/encoding.ts`, `src/l1-input/format-painter.ts`) — the narrow algebraic waist and admission/seal core — with thresholds `high 85 / low 80 / break 80`. Host/workbench/adapters are excluded from mutation to keep `gate:deep` wall-clock bounded; they are covered by unit, property/DST and real-browser Playwright suites instead. Extend the `mutate` array only if the deep gate timing budget is re-validated.

### Gate Honesty

`scripts/gate.ts` never reports `GATE PASSED` while anything is unverified: skipped Playwright (`SKIP_E2E=1`), skipped Stryker (`SKIP_STRYKER=1`), or a missing optional `dv`/`scip-typescript` binary make the gate print the unverified list and exit non-zero.

---

## 5. Architecture Documentation

- [`AGENTS.md`](AGENTS.md): Progressive-disclosure navigation map and single-owner routing table (`<= 85` lines).
- [`docs/01-nine-layer-architecture.md`](docs/01-nine-layer-architecture.md): Deep-module interfaces, physical invariants, and compile-time redlines for `spec/` and `L0–L9`.
- [`docs/02-capability-ownership-matrix.md`](docs/02-capability-ownership-matrix.md): 10-domain capability ownership matrix and 6 end-to-end cross-layer trace cards.
- [`docs/03-adr-catalog.md`](docs/03-adr-catalog.md): 12 Architecture Decision Records grounded in computer-science and layout-geometry invariants.
- [`docs/04-adversarial-open-source-review.md`](docs/04-adversarial-open-source-review.md): 8-engine open-source architecture trade-off matrix and acyclic hourglass DAG feasibility review.
- [`docs/05-extension-and-harness-guide.md`](docs/05-extension-and-harness-guide.md): Embedding guide, custom codecs/transports, and Playwright self-repair diagnostic bundle specification.
