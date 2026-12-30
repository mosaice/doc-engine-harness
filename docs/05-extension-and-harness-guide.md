# 05. Extension SDK & Self-Repairing Harness Guide

> Practical guide for embedding `doc-engine-harness`, building custom codecs and sync transports, and operating the Playwright self-verifying & self-repairing diagnostic harness.

---

## 1. Embedding the Paged Editor (`host/mount-editor.ts`)

`host/` is the thin browser runtime shell that binds `src/l0-model`–`src/l9-view` to HTML5 Canvas 2D, a hidden `<textarea>` IME/clipboard proxy, pointer hit-testing, and optional multi-tab collaboration.

```ts
import { mountEditor } from "../host/index.ts";
import { createDocument, createParagraph, createText } from "../src/l0-model/index.ts";
import { projectToolbarViewModel } from "../src/l9-view/index.ts";

const hostEl = document.getElementById("editor-stage")!;
const editor = mountEditor(hostEl, {
  initialDoc: createDocument([
    createParagraph([createText("Embedded Paged Document", ["bold"])], { outlineLevel: 1 }),
    createParagraph([createText("Ready for HiDPI pagination, tables, and subflows.")]),
  ]),
  clientId: "app-client-1",
  onChange: () => {
    const commandStates = editor.getEngine().getCommandStates();
    // Project toolbar state strictly from L3 CommandStateSnapshot via L9
    const toolbarViewModel = projectToolbarViewModel(commandStates);
    void toolbarViewModel;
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

---

## 5. End-to-End Capability Extension Checklist (Reference: `text_color`)

Adding a user-facing formatting or structural capability without violating single-ownership boundaries follows one fixed path across the 9 layers. The built-in **Text Color (`text_color`)** picker serves as the worked reference implementation:

| Layer / Area | Single Authoritative Location | What to Wire |
|---|---|---|
| Spec & Denials | [`spec/commands-and-denials.json`](../spec/commands-and-denials.json) | Register command metadata (`set_mark`) and canonical denial codes (`INVALID_MARK_PAYLOAD`, `SECTION_BREAK_INSIDE_TABLE_FORBIDDEN`). Never duplicate rule tables in code. |
| L0 Model | [`src/l0-model/marks.ts`](../src/l0-model/marks.ts) | Declare the mark type in `PARAMETERIZED_MARK_TYPES` / `MARK_ORDER`; reuse `isValidMark`, `normalizeMark`, `addMark`, and `removeMark` as the single schema contract. |
| L2 Selection | [`src/l2-selection/selection.ts`](../src/l2-selection/selection.ts) | Keep pending collapsed-caret marks on `TextSelectionShape.storedMarks` (with `storedMarksExplicit` so clearing a mark at a caret overrides adjacent text marks without inserting empty leaves). |
| L3 Commands & L4 Arbitration | [`src/l3-commands/contracts.ts`](../src/l3-commands/contracts.ts), [`src/l3-commands/commands.ts`](../src/l3-commands/commands.ts), [`src/l4-arbitration/admission.ts`](../src/l4-arbitration/admission.ts) | Validate runtime mark payloads via `isValidMark`, enforce admission identically in `evaluateCommandStates` and `executeCommand`, and expose read-only UI state (`activeTextColor`, `activeHeadingLevel`, `activeParagraphAlign`, `activeListNumId`, `selectionEmpty`) on `CommandStateSnapshot`. Format Painter mark diffing and atomic single-transaction application stay in `planFormatPainterMarkOperations` / `applyFormatPainterMarks`. |
| L5 Step & L6 History / L7 OT | [`src/l5-step/steps.ts`](../src/l5-step/steps.ts), [`src/l6-history/time-travel.ts`](../src/l6-history/time-travel.ts) | Compile edits down to closed `MarkStep` / `AttrStep` / `ReplaceStep` / `AnnotationStep` so Undo/Redo, OT rebase, and Time-Travel scrubbing work automatically with zero feature-specific branches. |
| L8 Layout & Host Paint | [`src/l8-layout/primitives.ts`](../src/l8-layout/primitives.ts), [`host/page-painter.ts`](../host/page-painter.ts) | Resolve styling purely in `resolveFragmentFontSpec` (`color`, `backgroundColor`, `fontSizePx`, `fontFamily`); keep `host/page-painter.ts` a thin consumer of `ResolvedFontStyle` (no mark-name branching in `host/`). |
| L9 View Projection | [`src/l9-view/index.ts`](../src/l9-view/index.ts) | Project read-only toolbar state (`projectTextColorViewModel(snapshot)`) strictly from `CommandStateSnapshot`—never import `l0-model` or branch on document structure in L9. |
| Codecs | [`src/adapters/codecs/canonical-json-codec.ts`](../src/adapters/codecs/canonical-json-codec.ts), [`src/adapters/codecs/markdown-codec.ts`](../src/adapters/codecs/markdown-codec.ts), [`src/adapters/codecs/html-clipboard-codec.ts`](../src/adapters/codecs/html-clipboard-codec.ts) | Preserve structured marks across `.docjson`, Markdown, and HTML clipboard while sharing allowlist sanitizers (`isSafeCssColor`, `isSafeHref`) in [`src/adapters/codecs/types.ts`](../src/adapters/codecs/types.ts). |
| Workbench UI & Test IDs | [`host/test-ids.ts`](../host/test-ids.ts), [`workbench/toolbar-defs.ts`](../workbench/toolbar-defs.ts), [`workbench/components/FormattingToolbar.tsx`](../workbench/components/FormattingToolbar.tsx), [`workbench/i18n.ts`](../workbench/i18n.ts), [`workbench/step-copy.ts`](../workbench/step-copy.ts) | Place the control inside an existing toolbar group with a floating popover so top chrome height does not grow; bind `preventBlur` so selection stays intact; localize labels, tooltips, denial copy, and Architecture Lab step descriptions in both `zh` and `en`. |
| Verification | [`tests/unit/text-color-and-audit-hardening.test.ts`](../tests/unit/text-color-and-audit-hardening.test.ts), [`e2e/deep-text-color-extension.spec.ts`](../e2e/deep-text-color-extension.spec.ts) | Cover runtime payload rejection, Undo/Redo, collapsed-caret clear, Format Painter, subflows, and codecs in unit tests, then verify real composited canvas RGB channels (plus hidden-canvas negative control and toolbar geometry) in Chromium Playwright with zero `waitForTimeout`. |

---

## 6. PR Workflow, Branch Protection & Pre-Push Hooks

- **`main` Branch Ruleset**: Direct pushes to `main` are prohibited. All changes must be developed on a feature branch and merged through a pull request following [`.github/pull_request_template.md`](../.github/pull_request_template.md).
- **Required CI Jobs (`.github/workflows/ci.yml`)**:
  - `gate`: Runs `node scripts/gate.ts --force full --changed-from origin/main` (Biome, `tsc --noEmit`, `dependency-cruiser`, AST guard, unit/adversarial/PBT/DST tests, capability-test enforcement, and real Chromium Playwright E2E) plus `pnpm run test:arch`.
  - `dv-clone-scan`: Indexes TypeScript with `scip-typescript` and runs `dv scan` + `dv report` to catch semantic code duplication.
- **Local Pre-Push Guard (`.githooks/pre-push`)**:
  - Activate repository hooks once per clone:
    ```sh
    git config core.hooksPath .githooks
    ```
  - Before running `node scripts/gate.ts`, `.githooks/pre-push` inspects push targets and rejects direct pushes to `refs/heads/main` (or `refs/heads/master`) immediately so you do not wait through a full gate run only to be rejected by the remote Ruleset.
  - Emergency override: `ALLOW_PUSH_MAIN=1 git push ...` bypasses only the local `main` target check (the gate still runs, and the reason must be documented in the PR).
