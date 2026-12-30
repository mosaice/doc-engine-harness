# 05. Extension SDK & Self-Repairing Harness Guide

> Practical guide for embedding `doc-engine-harness`, building custom codecs and sync transports, and operating the Playwright self-verifying & self-repairing diagnostic harness.

---

## 1. Embedding the Paged Editor (`host/mount-editor.ts`)

`host/` is the thin browser runtime shell that binds `src/l0-model`–`src/l9-view` to HTML5 Canvas 2D, a hidden `<textarea>` IME/clipboard proxy, pointer hit-testing, and optional multi-tab collaboration.

```ts
import { mountEditor } from "../host/index.ts";
import { createDocument, createParagraph, createText } from "../src/l0-model/index.ts";

const hostEl = document.getElementById("editor-stage")!;
const editor = mountEditor(hostEl, {
  initialDoc: createDocument([
    createParagraph([createText("Embedded Paged Document", ["bold"])], { outlineLevel: 1 }),
    createParagraph([createText("Ready for HiDPI pagination, tables, and subflows.")]),
  ]),
  clientId: "app-client-1",
  onChange: () => {
    const commandStates = editor.getCommandStates();
    // Project toolbar state strictly from L3 CommandStateSnapshot
    void commandStates;
  },
});
```

Key host capabilities:
- **Zero-dependency core**: All document algebra (`L0–L8`) runs identically in Node, Web Workers, or headless tests without DOM globals.
- **Modular thin browser shell**: `host/mount-editor.ts` acts solely as an assembly facade over single-responsibility host modules (`host/viewport-pool.ts`, `host/page-painter.ts`, `host/caret-ime-coordinator.ts`, `host/float-interaction.ts`, `host/harness-runtime.ts`, `host/stage-geometry.ts`). All AST queries, selection stepping, BiDi stepping, clipboard serialization, and format-painter mark planning live in `src/` and are enforced by `G-HOST-NO-SHADOW-KERNEL` (`scripts/arch-ast-guard.ts`) and `host-boundary-isolation` (`.dependency-cruiser.cjs`).
- **Frozen E2E contract (`host/harness-contracts.ts` & `host/test-ids.ts`)**: `window.__DOC_ENGINE_HARNESS__` exposes read-only diagnostics (`isIdle`, `getRenderSeq`, `getCaretScreenRect`, `getMountedCanvasDiagnostics`, `getVisibleLayoutSlice`, `getRecentTransactions`, `getCollabStatus`) without leaking mutable internal state.

---

## 2. Implementing a Custom `DocumentCodec<TRaw>`

All document codecs implement `DocumentCodec<TRaw>` from `src/adapters/codecs/types.ts`:

```ts
export interface CanonicalDocBundle {
  readonly doc: DocumentNode;
  readonly annotations: AnnotationTable;
  readonly subflows?: HeaderFooterCatalog;
}

export interface DocumentCodec<TRaw = string> {
  readonly formatId: string;
  readonly label: string;
  readonly fileExtension: string;
  readonly mimeType: string;
  serialize(bundle: CanonicalDocBundle): TRaw;
  deserialize(raw: TRaw): CanonicalDocBundle;
}
```

Built-in codecs:
- **`CanonicalJsonCodec`** (`src/adapters/codecs/canonical-json-codec.ts`): Lossless `.docjson` serialization preserving full tree structure, `AnnotationTable`, and `HeaderFooterCatalog`, with strict schema validation (`CodecValidationError`).
- **`MarkdownCodec`** (`src/adapters/codecs/markdown-codec.ts`): Bidirectional GFM Markdown built on `remark-parse`, `remark-gfm`, and `remark-stringify`.
- **`HtmlClipboardCodec`** (`src/adapters/codecs/html-clipboard-codec.ts`): Sanitized HTML fragment parsing built on `parse5` (strips `<script>` and unsafe handlers while preserving rich marks, paragraphs, and tables).

---

## 3. Plugging In a Custom Sync Transport

`BroadcastSequencerCore` (`src/adapters/transports/broadcast-sequencer.ts`) implements leader-elected authoritative OT sequencing, late-join `SNAPSHOT` catch-up, and failover over two minimal interfaces from `host/types.ts`:

- `RawBrowserBroadcastBus`: `{ postMessage(msg), subscribe(handler), close() }`
- `AsyncLockLeaseProvider`: `{ tryAcquire(onAcquired, onLost) }`

The default browser adapter (`host/browser-broadcast-bus.ts`) wires native `BroadcastChannel` + `navigator.locks` for zero-backend multi-tab sync. To connect a remote backend, provide a WebSocket or WebRTC `RawBrowserBroadcastBus` implementation while keeping the exact same `L7` OT step stream.

---

## 4. Playwright Self-Verifying & Self-Repairing Harness

### Anti-Fake-Green Principles
1. **Zero `waitForTimeout`**: `scripts/check-no-lore.ts` statically rejects any `waitForTimeout(` call under `e2e/`. Synchronization uses `expect.poll` on `window.__DOC_ENGINE_HARNESS__?.isIdle()`, `getRenderSeq()`, `getDocumentText()`, and canonical `data-testid` locators from `host/test-ids.ts`.
2. **Real Pixel & Coordinate Verification**:
   - Canvas pool tests verify bounded `<canvas>` DOM counts (`<= 10`), hardware-safe canvas heights (`<= 16384` at `dpr=2`), and semantic 2D pixel luminance (dark ink in `LineBox` bands + light paper background in margin bands).
   - Input tests verify the **3-way triangle invariant**: `getCaretScreenRect` → physical `page.mouse.click` → hidden `<textarea>` focus + `getSelectionSummary().head` + physical `page.keyboard.type` mutation.

### Bounded (`<= 30 KB`) Agent Self-Repair Bundle

When any Playwright test fails, `e2e/fixtures.ts` and `e2e/harness-diagnostic-reporter.ts` automatically write:
- `test-results/agent-diagnostics/<sanitized-test-slug>/failure-tab-0.png` (and `failure-tab-N.png` for multi-tab tests)
- `test-results/agent-diagnostics/<sanitized-test-slug>/report.json` (hard-capped at **`<= 30,720` bytes**)

The JSON bundle always preserves:
- `testTitle`, `file`, `errorMessage`, `errorStackSnippet`
- `viewportAndMode`: `{ url, activeElementTag, activeMode, activeZone, pageCount, renderSeq }`
- `mountedCanvases`: up to 10 entries with dimensions, `dpr`, `visible`, `lineBoxInkRatio`, and `marginBgRatio`
- `coordinateProbe`: last `probeClickAndVerify` record (`expectedCaretRect`, `clickedPoint`, `actualSelectionAfterClick`, `documentTextSnippet`)
- `visibleLayoutSlice`: bounded to at most 5 visible pages
- `recentTransactions`: last 8 transactions (up to 5 compact steps each)
- `collabStatus` & `consoleAndPageErrors`

On failure, stdout prints:
```text
[HARNESS-SELF-REPAIR] Diagnostic bundle written to test-results/agent-diagnostics/<slug>/report.json
```

AI agents inspect `report.json` and `failure-tab-0.png` directly to pinpoint the exact layer and invariant violation in a single turn.
