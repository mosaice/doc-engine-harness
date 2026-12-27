import {
  type AnnotationTable,
  contentSize,
  createAtom,
  createDocument,
  createParagraph,
  createTable,
  createTableCell,
  createTableRow,
  createText,
  DEFAULT_SECTION_PROPS,
  type DocumentNode,
  extractPlainText,
} from "../src/l0-model/index.ts";
import {
  type ActiveSubflowSession,
  type ClipboardInboundEnvelope,
  type ClipboardPasteOutcome,
  DocumentEngineCoordinator,
  HeaderFooterSubflowSessionManager,
  type OpenSubflowOutcome,
  type SubflowCloseOutcome,
  type SubflowCommandOutcome,
} from "../src/l1-input/index.ts";
import {
  type CanonicalSelection,
  commitSelectionWrite,
  type SelectionCandidate,
} from "../src/l2-selection/index.ts";
import type {
  CommandExecutionOutcome,
  CommandId,
  CommandParams,
} from "../src/l3-commands/index.ts";
import { applyStep, invertStep, type KernelDocState, type Step } from "../src/l5-step/index.ts";
import { AuthoritativeCollabServer, type WireStepEnvelope } from "../src/l7-collab/index.ts";
import {
  type BidiAffinity,
  type BidiVisualFragment,
  computePageOffsetInSection,
  extractSectionPropsList,
  type HeaderFooterCatalog,
  type HeaderFooterSlotKey,
  type HitTestResult,
  type LayoutSnapshot,
  layoutDocument,
  layoutPageHeaderFooterBands,
  type PageBox,
  type PageHeaderFooterLayout,
  resolveEffectiveSubflow,
  type SubflowKind,
  stepVisualCaret,
} from "../src/l8-layout/index.ts";
import {
  computePageViewPlacements,
  type PlacementStack,
  screenPointToPageLocal,
} from "../src/l9-view/index.ts";

export type ClientId = "A" | "B";
export type CanvasViewMode = "single" | "dual";
export type ConvergenceStatus = "CONVERGED" | "IN_FLIGHT_DIVERGED" | "OFFLINE_BUFFERED";

export type TimelineFrameSource = "command" | "paste" | "undo" | "redo" | "remote_ot";

export interface TimelineStepFrame {
  readonly frameIndex: number;
  readonly source: TimelineFrameSource;
  readonly label: string;
  readonly forwardSteps: readonly Step[];
  readonly inverseSteps: readonly Step[];
  readonly selectionBefore: SelectionCandidate;
  readonly selectionAfter: SelectionCandidate;
  readonly stepsSummary: readonly string[];
}

export interface TimeTravelProjection {
  readonly clientId: ClientId;
  readonly frameIndex: number;
  readonly headIndex: number;
  readonly label: string;
  readonly doc: DocumentNode;
  readonly annotations: AnnotationTable;
  readonly selection: CanonicalSelection;
  readonly layout: LayoutSnapshot;
  readonly placements: PlacementStack;
}

export interface NetworkStatusSnapshot {
  readonly serverVersion: number;
  readonly autoSync: boolean;
  readonly clientOnline: Readonly<Record<ClientId, boolean>>;
  readonly pendingOutboundA: number;
  readonly pendingOutboundB: number;
  readonly pendingInboundA: number;
  readonly pendingInboundB: number;
  readonly clientVersionA: number;
  readonly clientVersionB: number;
  readonly convergenceStatus: ConvergenceStatus;
}

export interface ClientRenderSnapshot {
  readonly clientId: ClientId;
  readonly doc: DocumentNode;
  readonly annotations: AnnotationTable;
  readonly selection: CanonicalSelection;
  readonly layout: LayoutSnapshot;
  readonly placements: PlacementStack;
  readonly prevPages: readonly PageBox[];
  readonly isTimeTraveling: boolean;
  readonly timeTravelFrameIndex: number | null;
  readonly timeTravelHeadIndex: number;
  readonly timeTravelBanner: string | null;
  readonly activeSubflow: ActiveSubflowSession | null;
}

export interface NetworkActionResult {
  readonly ok: boolean;
  readonly reason:
    | "sent"
    | "delivered"
    | "idle"
    | "offline"
    | "blocked_time_travel"
    | "schema_invalid";
  readonly stepsTransferred: number;
  readonly rebasedOverServer: boolean;
  readonly message: string;
}

export interface ScenarioResult {
  readonly scenarioId: number;
  readonly message: string;
}

export type WorkbenchCommandResult =
  CommandExecutionOutcome | { readonly status: "blocked_time_travel"; readonly message: string };

export type WorkbenchPasteResult =
  ClipboardPasteOutcome | { readonly status: "blocked_time_travel"; readonly message: string };

interface ClientTimeline {
  readonly baselineDoc: DocumentNode;
  readonly baselineAnnotations: AnnotationTable;
  readonly baselineSelection: SelectionCandidate;
  frames: TimelineStepFrame[];
  scrubIndex: number | null;
  projection: TimeTravelProjection | null;
}

function toSelectionCandidate(sel: CanonicalSelection): SelectionCandidate {
  if (sel.kind === "cell") {
    return {
      kind: "cell",
      tablePos: sel.tablePos,
      anchorCellPos: sel.anchorCellPos,
      headCellPos: sel.headCellPos,
    };
  }
  if (sel.kind === "node") {
    return { kind: "node", pos: sel.from };
  }
  return {
    kind: "text",
    anchor: sel.anchor,
    head: sel.head,
    affinity: sel.affinity,
    storedMarks: sel.storedMarks,
  };
}

function summarizeSteps(steps: readonly Step[]): readonly string[] {
  return steps.map((s) =>
    s.kind === "replace"
      ? `Replace(${s.from}..${s.to}, slice=${s.slice.size})`
      : s.kind === "attr"
        ? `Attr(pos=${s.pos})`
        : s.kind === "mark"
          ? `Mark(${s.op} ${s.mark} ${s.from}..${s.to})`
          : `Annotation(${s.action} ${s.entry.kind}:${s.entry.id} [${s.entry.start}..${s.entry.end}])`,
  );
}

function computeInverseSteps(
  beforeState: KernelDocState,
  forwardSteps: readonly Step[],
): readonly Step[] {
  let cursor = beforeState;
  const perStepInvs: Array<readonly Step[]> = [];
  for (const step of forwardSteps) {
    perStepInvs.push(invertStep(cursor, step));
    cursor = applyStep(cursor, step);
  }
  const inverseSteps: Step[] = [];
  for (let i = perStepInvs.length - 1; i >= 0; i -= 1) {
    inverseSteps.push(...perStepInvs[i]!);
  }
  return inverseSteps;
}

export function buildMultiDomainShowcaseDocument(): {
  doc: DocumentNode;
  annotations: AnnotationTable;
  catalog: HeaderFooterCatalog;
} {
  const compactPageSection = {
    ...DEFAULT_SECTION_PROPS,
    pageWidth: 520,
    pageHeight: 340,
    marginTop: 44,
    marginBottom: 44,
    marginLeft: 44,
    marginRight: 44,
    headerText: "Section 1 · Architecture Harness",
    footerText: "Dual-Tree BreakToken Engine",
  };

  const blocks = [
    createParagraph(
      [
        createText("1. Hourglass Waist (L5): ", ["bold"]),
        createText("All 300+ commands reduce to 4 closed Steps. Page "),
        createAtom("page_number"),
        createText(" of "),
        createAtom("num_pages"),
        createText("."),
      ],
      {
        floatingObstacles: [{ id: "float_hero", width: 110, height: 48, offsetY: 4 }],
      },
    ),
    createParagraph([
      createText("BiDi Line: Hello "),
      createText("שלום", ["bold"]),
      createText(" & "),
      createText("مرحبا 123"),
      createText(" World (ArrowLeft/Right steps visually)."),
    ]),
    createParagraph([createText("Item A: Empty section carriers never consume list numbers.")], {
      listNumId: 1,
    }),
    // Empty section boundary carrier (`isBodySectionBoundaryCarrier === true`)
    createParagraph([], {
      listNumId: 1,
      sectionProps: { ...compactPageSection, sectionType: "continuous" },
    }),
    createParagraph([createText("Item B: Numbering continues at 2. across collapsed carrier.")], {
      listNumId: 1,
    }),
    createTable([
      createTableRow(
        [
          createTableCell([createParagraph([createText("Layer", ["bold"])])]),
          createTableCell([createParagraph([createText("Merged Contract & Seam", ["bold"])])], {
            colSpan: 2,
          }),
        ],
        { isHeader: true },
      ),
      createTableRow([
        createTableCell([createParagraph([createText("L2/L4")])], { rowSpan: 2 }),
        createTableCell([createParagraph([createText("Selection Gate")])]),
        createTableCell([createParagraph([createText("commitSelectionWrite")])]),
      ]),
      createTableRow([
        createTableCell([createParagraph([createText("3-Stage Seal")])]),
        createTableCell([createParagraph([createText("Bounded post-fix + 4-step")])]),
      ]),
      createTableRow([
        createTableCell([createParagraph([createText("L8 Layout")])]),
        createTableCell([createParagraph([createText("2D Table Grid")])]),
        createTableCell([createParagraph([createText("BreakToken + PageBox ===")])]),
      ]),
      createTableRow([
        createTableCell([createParagraph([createText("L7 Collab")])]),
        createTableCell([createParagraph([createText("Authoritative OT")])]),
        createTableCell([createParagraph([createText("Mirror-Pair + Selective Undo")])]),
      ]),
    ]),
    createParagraph([
      createText(
        "Trailing Page Paragraph: Edit paragraph 1 and watch trailing PageBox instances highlight GREEN (=== reference reused)!",
      ),
    ]),
  ];

  const doc = createDocument(blocks, { sectionProps: compactPageSection });
  const annotations: AnnotationTable = [
    {
      id: "bm_spine",
      kind: "bookmark",
      start: 1,
      end: 25,
      startAssoc: -1,
      endAssoc: -1,
    },
  ];
  const headerDoc = createDocument([
    createParagraph([
      createText("Harness Header · Page "),
      createAtom("page_number"),
      createText(" / "),
      createAtom("num_pages"),
    ]),
  ]);
  const footerDoc = createDocument([
    createParagraph([createText("Dual-Tree BreakToken Engine · Live Subflow")]),
  ]);
  const catalog: HeaderFooterCatalog = {
    sections: [
      {
        slots: {
          "header:default": headerDoc,
          "footer:default": footerDoc,
        },
      },
      {
        linkToPrevious: {
          "header:default": true,
          "footer:default": true,
        },
      },
    ],
  };

  return { doc, annotations, catalog };
}

/**
 * Headless Testable Workbench Controller (`workbench/workbench-controller.ts`).
 * Drives both the browser Canvas UI (`workbench/main.ts`) and headless Vitest suites
 * (`tests/unit/workbench-controller.test.ts`) with identical L1–L9 orchestration:
 * - Dual-Client Collaborative Network Lab (`Client A` + `Client B` + `AuthoritativeCollabServer`)
 * - Step-delta Transaction Time-Travel Scrubber (zero full-doc clones per frame)
 * - Header/Footer Subflow interactive sessions (`HeaderFooterSubflowSessionManager`)
 * - BiDi visual arrow stepping (`stepVisualCaret`) & split-caret affinity toggle
 * - 6 one-click interactive Showcase Scenarios
 */
export class WorkbenchController {
  private clients!: Record<ClientId, DocumentEngineCoordinator>;
  private subflows!: Record<ClientId, HeaderFooterSubflowSessionManager>;
  private timelines!: Record<ClientId, ClientTimeline>;
  private prevPages!: Record<ClientId, readonly PageBox[]>;
  private server!: AuthoritativeCollabServer;

  private activeClient: ClientId = "A";
  private viewMode: CanvasViewMode = "single";
  private autoSync = true;
  private clientOnline: Record<ClientId, boolean> = { A: true, B: true };
  private hidePageWhitespace = false;
  private lastBannerMessage = "";

  public constructor() {
    this.resetWithShowcase();
  }

  public getActiveClientId(): ClientId {
    return this.activeClient;
  }

  public setActiveClient(clientId: ClientId): void {
    this.activeClient = clientId;
  }

  public getViewMode(): CanvasViewMode {
    return this.viewMode;
  }

  public setViewMode(mode: CanvasViewMode): void {
    this.viewMode = mode;
  }

  public getEngine(clientId: ClientId = this.activeClient): DocumentEngineCoordinator {
    return this.clients[clientId];
  }

  public getSubflowManager(
    clientId: ClientId = this.activeClient,
  ): HeaderFooterSubflowSessionManager {
    return this.subflows[clientId];
  }

  public getServer(): AuthoritativeCollabServer {
    return this.server;
  }

  public getLastBannerMessage(): string {
    return this.lastBannerMessage;
  }

  public isAutoSync(): boolean {
    return this.autoSync;
  }

  public setAutoSync(enabled: boolean): void {
    this.autoSync = enabled;
    if (enabled) {
      this.syncAllNetwork();
    }
  }

  public isClientOnline(clientId: ClientId): boolean {
    return this.clientOnline[clientId];
  }

  public setClientOnline(clientId: ClientId, online: boolean): void {
    this.clientOnline = { ...this.clientOnline, [clientId]: online };
    if (online && this.autoSync) {
      this.syncAllNetwork();
    }
  }

  public getHidePageWhitespace(): boolean {
    return this.hidePageWhitespace;
  }

  public setHidePageWhitespace(hide: boolean): void {
    this.hidePageWhitespace = hide;
    for (const cid of ["A", "B"] as const) {
      this.prevPages[cid] = this.clients[cid].getLayout().pages;
      this.clients[cid].setHidePageWhitespace(hide);
      const tl = this.timelines[cid];
      if (tl.projection) {
        tl.projection = {
          ...tl.projection,
          placements: computePageViewPlacements(tl.projection.layout, {
            hidePageWhitespace: hide,
            pageGap: 24,
          }),
        };
      }
    }
  }

  public setDocumentFlags(
    flags: { readonly readOnly?: boolean; readonly trackRevisions?: boolean },
    clientId: ClientId = this.activeClient,
  ): void {
    if (this.isTimeTraveling(clientId)) return;
    this.clients[clientId].setDocumentFlags(flags);
    this.subflows[clientId].setHostDocument(this.clients[clientId].getState().doc);
  }

  public getNetworkStatus(): NetworkStatusSnapshot {
    const collabA = this.clients.A.getCollabState();
    const collabB = this.clients.B.getCollabState();
    const pendingOutboundA = collabA.unconfirmed.length;
    const pendingOutboundB = collabB.unconfirmed.length;
    const pendingInboundA = this.server.getStepsSince(collabA.version).length;
    const pendingInboundB = this.server.getStepsSince(collabB.version).length;

    const offlineBuffered =
      (!this.clientOnline.A && (pendingOutboundA > 0 || pendingInboundA > 0)) ||
      (!this.clientOnline.B && (pendingOutboundB > 0 || pendingInboundB > 0));
    const inFlightDiverged =
      pendingOutboundA > 0 || pendingOutboundB > 0 || pendingInboundA > 0 || pendingInboundB > 0;

    const convergenceStatus: ConvergenceStatus = offlineBuffered
      ? "OFFLINE_BUFFERED"
      : inFlightDiverged
        ? "IN_FLIGHT_DIVERGED"
        : "CONVERGED";

    return {
      serverVersion: this.server.getVersion(),
      autoSync: this.autoSync,
      clientOnline: { ...this.clientOnline },
      pendingOutboundA,
      pendingOutboundB,
      pendingInboundA,
      pendingInboundB,
      clientVersionA: collabA.version,
      clientVersionB: collabB.version,
      convergenceStatus,
    };
  }

  public getTimelineFrames(clientId: ClientId = this.activeClient): readonly TimelineStepFrame[] {
    return this.timelines[clientId].frames;
  }

  public getTimelineHeadIndex(clientId: ClientId = this.activeClient): number {
    return this.timelines[clientId].frames.length;
  }

  public getScrubIndex(clientId: ClientId = this.activeClient): number {
    const tl = this.timelines[clientId];
    return tl.scrubIndex ?? tl.frames.length;
  }

  public isTimeTraveling(clientId: ClientId = this.activeClient): boolean {
    const tl = this.timelines[clientId];
    return tl.scrubIndex !== null && tl.scrubIndex < tl.frames.length;
  }

  public getTimeTravelBanner(clientId: ClientId = this.activeClient): string | null {
    const tl = this.timelines[clientId];
    if (tl.scrubIndex === null || tl.scrubIndex >= tl.frames.length) return null;
    return `TIME-TRAVEL PREVIEW (Frame ${tl.scrubIndex} / ${tl.frames.length} — Read-Only)`;
  }

  public getClientRenderSnapshot(clientId: ClientId = this.activeClient): ClientRenderSnapshot {
    const tl = this.timelines[clientId];
    const engine = this.clients[clientId];
    const activeSubflow = this.subflows[clientId].getActiveSession();

    if (tl.projection && tl.scrubIndex !== null && tl.scrubIndex < tl.frames.length) {
      return {
        clientId,
        doc: tl.projection.doc,
        annotations: tl.projection.annotations,
        selection: tl.projection.selection,
        layout: tl.projection.layout,
        placements: tl.projection.placements,
        prevPages: [],
        isTimeTraveling: true,
        timeTravelFrameIndex: tl.scrubIndex,
        timeTravelHeadIndex: tl.frames.length,
        timeTravelBanner: this.getTimeTravelBanner(clientId),
        activeSubflow: null,
      };
    }

    const st = engine.getState();
    return {
      clientId,
      doc: st.doc,
      annotations: st.annotations,
      selection: st.selection,
      layout: engine.getLayout(),
      placements: engine.getPlacements(),
      prevPages: this.prevPages[clientId],
      isTimeTraveling: false,
      timeTravelFrameIndex: null,
      timeTravelHeadIndex: tl.frames.length,
      timeTravelBanner: null,
      activeSubflow,
    };
  }

  /**
   * Projects historical Frame `k` (`0 <= k <= N`) by replaying stored `Step[]` deltas
   * (inverse steps backward from live head), without ever storing full document clones per frame.
   */
  public scrubTimeline(
    frameIndex: number,
    clientId: ClientId = this.activeClient,
  ): TimeTravelProjection | null {
    const tl = this.timelines[clientId];
    const headIndex = tl.frames.length;
    const clamped = Math.max(0, Math.min(headIndex, Math.floor(frameIndex)));

    if (clamped >= headIndex) {
      const wasTimeTraveling = tl.scrubIndex !== null && tl.scrubIndex < headIndex;
      tl.scrubIndex = null;
      tl.projection = null;
      if (wasTimeTraveling && this.autoSync) {
        this.syncAllNetwork();
      }
      return null;
    }

    const engine = this.clients[clientId];
    const liveState = engine.getState();
    let projected: KernelDocState = {
      doc: liveState.doc,
      annotations: liveState.annotations,
    };

    for (let i = headIndex - 1; i >= clamped; i -= 1) {
      const frame = tl.frames[i]!;
      for (const invStep of frame.inverseSteps) {
        projected = applyStep(projected, invStep);
      }
    }

    const targetSelCandidate =
      clamped === 0 ? tl.baselineSelection : tl.frames[clamped - 1]!.selectionAfter;
    let selection: CanonicalSelection;
    try {
      selection = commitSelectionWrite(projected.doc, targetSelCandidate, "history_restore");
    } catch {
      selection = commitSelectionWrite(
        projected.doc,
        { kind: "text", anchor: 1, head: 1 },
        "history_restore",
      );
    }

    const layout = layoutDocument(projected.doc, null, null);
    const placements = computePageViewPlacements(layout, {
      hidePageWhitespace: this.hidePageWhitespace,
      pageGap: 24,
    });

    const label = clamped === 0 ? "Frame 0 (Baseline)" : tl.frames[clamped - 1]!.label;
    const projection: TimeTravelProjection = {
      clientId,
      frameIndex: clamped,
      headIndex,
      label,
      doc: projected.doc,
      annotations: projected.annotations,
      selection,
      layout,
      placements,
    };
    tl.scrubIndex = clamped;
    tl.projection = projection;
    return projection;
  }

  public resumeLiveTimeline(clientId: ClientId = this.activeClient): void {
    const tl = this.timelines[clientId];
    const wasTimeTraveling = tl.scrubIndex !== null && tl.scrubIndex < tl.frames.length;
    tl.scrubIndex = null;
    tl.projection = null;
    if (wasTimeTraveling && this.autoSync) {
      this.syncAllNetwork();
    }
  }

  public setSelection(
    candidate: SelectionCandidate,
    clientId: ClientId = this.activeClient,
  ): boolean {
    if (this.isTimeTraveling(clientId)) return false;
    this.clients[clientId].setSelection(candidate);
    return true;
  }

  public toggleCaretAffinity(clientId: ClientId = this.activeClient): BidiAffinity {
    const engine = this.clients[clientId];
    const sel = engine.getState().selection;
    if (this.isTimeTraveling(clientId)) {
      return sel.affinity;
    }
    const nextAffinity: BidiAffinity = sel.affinity === "forward" ? "backward" : "forward";
    if (sel.kind === "text") {
      engine.setSelection({
        kind: "text",
        anchor: sel.anchor,
        head: sel.head,
        affinity: nextAffinity,
        storedMarks: sel.storedMarks,
      });
    }
    return nextAffinity;
  }

  /**
   * Visual BiDi arrow stepping (`ArrowLeft` / `ArrowRight`) using L8 `stepVisualCaret`.
   * Steps smoothly across LTR<->RTL split-caret boundaries and across adjacent lines.
   */
  public stepVisualArrow(
    arrow: "left" | "right",
    clientId: ClientId = this.activeClient,
  ): { readonly pos: number; readonly affinity: BidiAffinity } {
    const engine = this.clients[clientId];
    const sel = engine.getState().selection;
    if (this.isTimeTraveling(clientId)) {
      return { pos: sel.head, affinity: sel.affinity };
    }

    const layout = engine.getLayout();
    const allLines = layout.pages.flatMap((p) => p.lines.filter((l) => !l.isRepeatedTableHeader));
    const curLineIdx = allLines.findIndex((l) => sel.head >= l.posFrom && sel.head <= l.posTo);
    if (curLineIdx === -1) {
      const maxPos = contentSize(engine.getState().doc);
      const nextPos =
        arrow === "right" ? Math.min(maxPos, sel.head + 1) : Math.max(0, sel.head - 1);
      engine.setSelection({ kind: "text", anchor: nextPos, head: nextPos, affinity: "forward" });
      return { pos: nextPos, affinity: "forward" };
    }

    const line = allLines[curLineIdx]!;
    const visualFrags: BidiVisualFragment[] = line.fragments.map((f) => {
      const level = f.bidiLevel ?? 0;
      return {
        kind: f.kind,
        text: f.text,
        marks: f.marks,
        posFrom: f.posFrom,
        posTo: f.posTo,
        x: f.x,
        width: f.width,
        bidiLevel: level,
        direction: level % 2 === 0 ? "ltr" : "rtl",
        isDynamicField: f.isDynamicField,
        y: f.y,
        height: f.height,
      };
    });

    const stepped = stepVisualCaret(visualFrags, line.posFrom, sel.head, sel.affinity, arrow);

    // If visual caret stayed at the exact same (pos, affinity), step to adjacent line if available
    if (stepped.pos === sel.head && stepped.affinity === sel.affinity) {
      if (arrow === "right" && curLineIdx + 1 < allLines.length) {
        const nextLine = allLines[curLineIdx + 1]!;
        engine.setSelection({
          kind: "text",
          anchor: nextLine.posFrom,
          head: nextLine.posFrom,
          affinity: "forward",
        });
        return { pos: nextLine.posFrom, affinity: "forward" };
      }
      if (arrow === "left" && curLineIdx > 0) {
        const prevLine = allLines[curLineIdx - 1]!;
        engine.setSelection({
          kind: "text",
          anchor: prevLine.posTo,
          head: prevLine.posTo,
          affinity: "backward",
        });
        return { pos: prevLine.posTo, affinity: "backward" };
      }
    }

    engine.setSelection({
      kind: "text",
      anchor: stepped.pos,
      head: stepped.pos,
      affinity: stepped.affinity,
    });
    return stepped;
  }

  public dispatchCommand(
    commandId: CommandId,
    params?: CommandParams,
    clientId: ClientId = this.activeClient,
  ): WorkbenchCommandResult {
    if (this.isTimeTraveling(clientId)) {
      return {
        status: "blocked_time_travel",
        message: `${this.getTimeTravelBanner(clientId)} — Resume Live to edit.`,
      };
    }

    const engine = this.clients[clientId];
    const beforeState = engine.getState();
    this.prevPages[clientId] = engine.getLayout().pages;

    const outcome = engine.dispatchCommand(commandId, params);
    if (outcome.status === "executed") {
      this.recordTimelineFrame(
        clientId,
        "command",
        commandId,
        { doc: beforeState.doc, annotations: beforeState.annotations },
        beforeState.selection,
        outcome.transaction.after.selection,
        outcome.transaction.steps,
      );
      this.subflows[clientId].setHostDocument(engine.getState().doc);
      this.afterLocalMutation(clientId);
    }
    return outcome;
  }

  public paste(
    envelope: ClipboardInboundEnvelope,
    clientId: ClientId = this.activeClient,
  ): WorkbenchPasteResult {
    if (this.isTimeTraveling(clientId)) {
      return {
        status: "blocked_time_travel",
        message: `${this.getTimeTravelBanner(clientId)} — Resume Live to paste.`,
      };
    }

    const engine = this.clients[clientId];
    const beforeState = engine.getState();
    this.prevPages[clientId] = engine.getLayout().pages;

    const outcome = engine.paste(envelope);
    if (outcome.status === "committed") {
      this.recordTimelineFrame(
        clientId,
        "paste",
        `paste (${outcome.usedCarrier})`,
        { doc: beforeState.doc, annotations: beforeState.annotations },
        beforeState.selection,
        outcome.transaction.after.selection,
        outcome.transaction.steps,
      );
      this.subflows[clientId].setHostDocument(engine.getState().doc);
      this.afterLocalMutation(clientId);
    }
    return outcome;
  }

  public undo(clientId: ClientId = this.activeClient): boolean {
    if (this.isTimeTraveling(clientId)) return false;
    const subflow = this.subflows[clientId];
    if (subflow.getActiveSession()) {
      return subflow.undoSubflow();
    }

    const engine = this.clients[clientId];
    const beforeState = engine.getState();
    this.prevPages[clientId] = engine.getLayout().pages;

    const ok = engine.undo();
    if (!ok) return false;

    const redoTop = engine.getHistory().redoBranch[engine.getHistory().redoBranch.length - 1];
    if (redoTop && redoTop.forwardSteps.length > 0) {
      this.recordTimelineFrameWithInverses(
        clientId,
        "undo",
        `undo (${redoTop.commandId})`,
        beforeState.selection,
        engine.getState().selection,
        redoTop.forwardSteps,
        redoTop.inverseSteps,
      );
    }
    this.subflows[clientId].setHostDocument(engine.getState().doc);
    this.afterLocalMutation(clientId);
    return true;
  }

  public redo(clientId: ClientId = this.activeClient): boolean {
    if (this.isTimeTraveling(clientId)) return false;
    const subflow = this.subflows[clientId];
    if (subflow.getActiveSession()) {
      return subflow.redoSubflow();
    }

    const engine = this.clients[clientId];
    const beforeState = engine.getState();
    this.prevPages[clientId] = engine.getLayout().pages;

    const ok = engine.redo();
    if (!ok) return false;

    const undoTop = engine.getHistory().undoBranch[engine.getHistory().undoBranch.length - 1];
    if (undoTop && undoTop.forwardSteps.length > 0) {
      this.recordTimelineFrameWithInverses(
        clientId,
        "redo",
        `redo (${undoTop.commandId})`,
        beforeState.selection,
        engine.getState().selection,
        undoTop.forwardSteps,
        undoTop.inverseSteps,
      );
    }
    this.subflows[clientId].setHostDocument(engine.getState().doc);
    this.afterLocalMutation(clientId);
    return true;
  }

  /**
   * Sends pending outbound steps from `clientId` to `AuthoritativeCollabServer`.
   * If `baseVersion` is stale (`409 version_mismatch`), automatically pulls missing server
   * envelopes, executes OT rebase + mirror-pair recovery on `clientId`, and submits the rebased batch!
   */
  public sendClientToServer(clientId: ClientId): NetworkActionResult {
    if (this.isTimeTraveling(clientId)) {
      return {
        ok: false,
        reason: "blocked_time_travel",
        stepsTransferred: 0,
        rebasedOverServer: false,
        message: `${this.getTimeTravelBanner(clientId)} — Resume Live before syncing.`,
      };
    }
    if (!this.clientOnline[clientId]) {
      return {
        ok: false,
        reason: "offline",
        stepsTransferred: 0,
        rebasedOverServer: false,
        message: `Client ${clientId} is OFFLINE; outbound batch remains buffered.`,
      };
    }

    const engine = this.clients[clientId];
    let batch = engine.flushSendableCollabBatch();
    if (!batch) {
      return {
        ok: true,
        reason: "idle",
        stepsTransferred: 0,
        rebasedOverServer: false,
        message: `Client ${clientId} has no pending outbound steps.`,
      };
    }

    let rebasedOverServer = false;
    let submitRes = this.server.submitBatch(batch);

    if (!submitRes.accepted && submitRes.reason === "version_mismatch") {
      // Pull missing authoritative envelopes and rebase local unconfirmed steps
      const missing = this.server.getStepsSince(engine.getCollabState().version);
      if (missing.length > 0) {
        this.applyRemoteEnvelopesToClient(clientId, missing);
        rebasedOverServer = true;
      }
      batch = engine.flushSendableCollabBatch();
      if (!batch) {
        return {
          ok: true,
          reason: "sent",
          stepsTransferred: 0,
          rebasedOverServer,
          message: `Client ${clientId} rebased over server v${this.server.getVersion()} (all local steps subsumed/acked).`,
        };
      }
      submitRes = this.server.submitBatch(batch);
    }

    if (!submitRes.accepted) {
      return {
        ok: false,
        reason: "schema_invalid",
        stepsTransferred: 0,
        rebasedOverServer,
        message: `Server rejected Client ${clientId} batch (${submitRes.reason}).`,
      };
    }

    // Acknowledge sender's accepted envelopes so its outbound queue clears immediately,
    // while peer retains pendingInbound until `deliverServerToClient(peer)`.
    this.applyRemoteEnvelopesToClient(clientId, submitRes.newEnvelopes);

    return {
      ok: true,
      reason: "sent",
      stepsTransferred: submitRes.newEnvelopes.length,
      rebasedOverServer,
      message: `Client ${clientId} -> Server v${submitRes.version} (${submitRes.newEnvelopes.length} step${submitRes.newEnvelopes.length === 1 ? "" : "s"}${rebasedOverServer ? ", OT-rebased" : ""}).`,
    };
  }

  /**
   * Stepwise downlink delivery from `AuthoritativeCollabServer` to `clientId`.
   */
  public deliverServerToClient(clientId: ClientId): NetworkActionResult {
    if (this.isTimeTraveling(clientId)) {
      return {
        ok: false,
        reason: "blocked_time_travel",
        stepsTransferred: 0,
        rebasedOverServer: false,
        message: `${this.getTimeTravelBanner(clientId)} — Resume Live before delivering.`,
      };
    }
    if (!this.clientOnline[clientId]) {
      return {
        ok: false,
        reason: "offline",
        stepsTransferred: 0,
        rebasedOverServer: false,
        message: `Client ${clientId} is OFFLINE; downlink delivery paused.`,
      };
    }

    const engine = this.clients[clientId];
    const missing = this.server.getStepsSince(engine.getCollabState().version);
    if (missing.length === 0) {
      return {
        ok: true,
        reason: "idle",
        stepsTransferred: 0,
        rebasedOverServer: false,
        message: `Client ${clientId} is already at server v${this.server.getVersion()}.`,
      };
    }

    const hadUnconfirmed = engine.getCollabState().unconfirmed.length > 0;
    this.applyRemoteEnvelopesToClient(clientId, missing);
    return {
      ok: true,
      reason: "delivered",
      stepsTransferred: missing.length,
      rebasedOverServer: hadUnconfirmed,
      message: `Server -> Client ${clientId}: delivered ${missing.length} envelope${missing.length === 1 ? "" : "s"} (v${engine.getCollabState().version}${hadUnconfirmed ? ", OT-rebased local queue" : ""}).`,
    };
  }

  /**
   * Drains all online client outbound/inbound flight queues to full quiescence.
   */
  public syncAllNetwork(): NetworkStatusSnapshot {
    for (let round = 0; round < 16; round += 1) {
      let progressed = false;
      for (const cid of ["A", "B"] as const) {
        if (!this.clientOnline[cid] || this.isTimeTraveling(cid)) continue;
        const delivered = this.deliverServerToClient(cid);
        if (delivered.stepsTransferred > 0) progressed = true;
        const sent = this.sendClientToServer(cid);
        if (sent.stepsTransferred > 0 || sent.rebasedOverServer) progressed = true;
      }
      if (!progressed) break;
    }
    return this.getNetworkStatus();
  }

  // --- Header/Footer Subflow Interactive Mode ---

  public getPageHeaderFooterBands(clientId: ClientId, pageIndex: number): PageHeaderFooterLayout {
    const tl = this.timelines[clientId];
    if (tl.projection && tl.scrubIndex !== null && tl.scrubIndex < tl.frames.length) {
      const { doc, layout } = tl.projection;
      const clampedPageIdx = Math.max(0, Math.min(layout.pages.length - 1, pageIndex));
      const pageBox = layout.pages[clampedPageIdx]!;
      const pageOffsetInSection = computePageOffsetInSection(layout.pages, clampedPageIdx);
      const sectionPropsList = extractSectionPropsList(doc);
      const catalog = this.subflows[clientId].getCatalog();
      const resolvedHeader = resolveEffectiveSubflow(
        catalog,
        sectionPropsList,
        pageBox.sectionIndex,
        pageOffsetInSection,
        pageBox.displayPageNumber,
        "header",
      );
      const resolvedFooter = resolveEffectiveSubflow(
        catalog,
        sectionPropsList,
        pageBox.sectionIndex,
        pageOffsetInSection,
        pageBox.displayPageNumber,
        "footer",
      );
      return layoutPageHeaderFooterBands(
        pageBox,
        resolvedHeader,
        resolvedFooter,
        layout.pages.length,
      );
    }
    return this.subflows[clientId].layoutPageBands(pageIndex);
  }

  public toggleHeaderFooterSubflow(
    kind: SubflowKind = "header",
    pageIndex = 0,
    clientId: ClientId = this.activeClient,
  ):
    | OpenSubflowOutcome
    | SubflowCloseOutcome
    | { readonly status: "blocked_time_travel"; readonly message: string } {
    if (this.isTimeTraveling(clientId)) {
      return {
        status: "blocked_time_travel",
        message: `${this.getTimeTravelBanner(clientId)} — Resume Live to edit header/footer.`,
      };
    }
    const mgr = this.subflows[clientId];
    if (mgr.getActiveSession()) {
      return mgr.closeSubflowSession("toolbar_toggle");
    }
    return mgr.openSubflowSession(pageIndex, kind, "toolbar_toggle");
  }

  public handleCanvasDoubleClick(
    clientId: ClientId,
    screenX: number,
    screenY: number,
  ): {
    readonly target: "header" | "footer" | "body";
    readonly session: ActiveSubflowSession | null;
  } {
    this.activeClient = clientId;
    if (this.isTimeTraveling(clientId)) {
      return { target: "body", session: null };
    }
    const engine = this.clients[clientId];
    const pageCoord = screenPointToPageLocal(engine.getPlacements(), screenX, screenY);
    return this.subflows[clientId].handlePageDoubleClick(
      pageCoord.pageIndex,
      pageCoord.pageLocalX,
      pageCoord.pageLocalY,
    );
  }

  public handleCanvasClick(
    clientId: ClientId,
    screenX: number,
    screenY: number,
  ): {
    readonly surface: "subflow" | "body";
    readonly pos: number;
    readonly hitDynamicField: boolean;
  } {
    this.activeClient = clientId;
    if (this.isTimeTraveling(clientId)) {
      const snap = this.getClientRenderSnapshot(clientId);
      return { surface: "body", pos: snap.selection.head, hitDynamicField: false };
    }

    const engine = this.clients[clientId];
    const mgr = this.subflows[clientId];
    const activeSubflow = mgr.getActiveSession();
    const pageCoord = screenPointToPageLocal(engine.getPlacements(), screenX, screenY);

    if (activeSubflow) {
      const page = engine.getLayout().pages[pageCoord.pageIndex];
      const inHeader = page !== undefined && pageCoord.pageLocalY < page.marginTop;
      const inFooter =
        page !== undefined && pageCoord.pageLocalY >= page.pageHeight - page.marginBottom;
      if (
        (activeSubflow.kind === "header" && inHeader) ||
        (activeSubflow.kind === "footer" && inFooter)
      ) {
        const hit: HitTestResult | null = mgr.clickSubflowPoint(
          pageCoord.pageLocalX,
          pageCoord.pageLocalY,
        );
        if (hit) {
          return {
            surface: "subflow",
            pos: hit.pos,
            hitDynamicField: hit.hitDynamicField,
          };
        }
      }
    }

    this.prevPages[clientId] = engine.getLayout().pages;
    const res = engine.clickScreenPoint(screenX, screenY);
    return {
      surface: "body",
      pos: res.pos,
      hitDynamicField: res.hitDynamicField,
    };
  }

  public dispatchSubflowCommand(
    commandId: CommandId,
    params?: CommandParams,
    clientId: ClientId = this.activeClient,
  ): SubflowCommandOutcome | { readonly status: "blocked_time_travel"; readonly message: string } {
    if (this.isTimeTraveling(clientId)) {
      return {
        status: "blocked_time_travel",
        message: `${this.getTimeTravelBanner(clientId)} — Resume Live to edit subflow.`,
      };
    }
    return this.subflows[clientId].dispatchSubflowCommand(commandId, params);
  }

  public setSubflowLinkToPrevious(
    sectionIndex: number,
    slotKey: HeaderFooterSlotKey,
    linked: boolean,
    clientId: ClientId = this.activeClient,
  ): HeaderFooterCatalog {
    if (this.isTimeTraveling(clientId)) {
      return this.subflows[clientId].getCatalog();
    }
    return this.subflows[clientId].setLinkToPrevious(sectionIndex, slotKey, linked);
  }

  /**
   * Routes a keyboard editing action (`insert_text`, `delete_backward`, `delete_forward`, `enter_key`)
   * to the active Header/Footer subflow if open, otherwise to the active body coordinator.
   */
  public dispatchActiveSurfaceCommand(
    commandId: CommandId,
    params?: CommandParams,
    clientId: ClientId = this.activeClient,
  ): WorkbenchCommandResult | SubflowCommandOutcome {
    if (this.subflows[clientId].getActiveSession()) {
      return this.dispatchSubflowCommand(commandId, params, clientId);
    }
    return this.dispatchCommand(commandId, params, clientId);
  }

  // --- 6 One-Click Interactive Showcase Scenarios ---

  public resetWithShowcase(): ScenarioResult {
    const { doc, annotations, catalog } = buildMultiDomainShowcaseDocument();
    this.initializeSession(doc, annotations, catalog, {
      autoSync: true,
      viewMode: "single",
    });
    const message =
      "Loaded Multi-Domain Showcase: Floats, {PAGE}/{NUMPAGES}, Collapsed Carrier, Merged rowSpan/colSpan Table, BiDi Line, Bookmark & Header/Footer Subflow.";
    this.lastBannerMessage = message;
    return { scenarioId: 1, message };
  }

  public runScenario(scenarioId: 1 | 2 | 3 | 4 | 5 | 6): ScenarioResult {
    switch (scenarioId) {
      case 1:
        return this.resetWithShowcase();

      case 2: {
        // Ensure we have multi-page showcase loaded if current doc has only 1 page
        if (this.clients[this.activeClient].getLayout().pages.length < 2) {
          this.resetWithShowcase();
        }
        this.resumeLiveTimeline(this.activeClient);
        this.clients[this.activeClient].setSelection({ kind: "text", anchor: 1, head: 1 });
        this.dispatchCommand("insert_text", { text: "[EditP1] " }, this.activeClient);
        const diag = this.clients[this.activeClient].getLayout().diagnostics;
        const message = `Edited Page 1: reflowed=${diag.reflowedPagesCount} page(s), === reference-reused=${diag.reusedPagesCount} trailing page(s)!`;
        this.lastBannerMessage = message;
        return { scenarioId: 2, message };
      }

      case 3: {
        const baseDoc = createDocument(
          [
            createParagraph([createText("Shared Document")]),
            createParagraph([
              createText("Use Manual Network Queue: Send B -> Deliver A -> Send A -> Undo A!"),
            ]),
          ],
          {
            sectionProps: {
              ...DEFAULT_SECTION_PROPS,
              pageWidth: 440,
              pageHeight: 280,
              marginTop: 38,
              marginBottom: 38,
              marginLeft: 36,
              marginRight: 36,
              headerText: "Dual-Client OT Sandbox",
              footerText: "Selective Collaborative Undo",
            },
          },
        );
        this.initializeSession(
          baseDoc,
          [],
          { sections: [{}] },
          {
            autoSync: false,
            viewMode: "dual",
          },
        );

        // Stage concurrent unconfirmed edits on BOTH Client A and Client B in manual queue mode
        this.clients.A.setSelection({ kind: "text", anchor: 1, head: 1 });
        this.dispatchCommand("insert_text", { text: "Alice:" }, "A");

        this.clients.B.setSelection({ kind: "text", anchor: 16, head: 16 });
        this.dispatchCommand("insert_text", { text: " [BobPeerEdit]" }, "B");

        this.activeClient = "A";
        const message =
          "Dual-Client Manual Queue staged! Client A ('Alice:') & Client B (' [BobPeerEdit]') are diverged in-flight. Click Send B -> Deliver A -> Send A -> Undo A!";
        this.lastBannerMessage = message;
        return { scenarioId: 3, message };
      }

      case 4: {
        const bidiDoc = createDocument(
          [
            createParagraph([createText("LTR "), createText("שלום 123 مرحبا"), createText(" End")]),
            createParagraph([createText("שלום Hello 456 עולם")]),
            createParagraph([
              createText(
                "Toggle Affinity (backward/forward) or press ArrowLeft/ArrowRight to step visually across LTR<->RTL split-caret boundaries.",
              ),
            ]),
          ],
          {
            sectionProps: {
              ...DEFAULT_SECTION_PROPS,
              pageWidth: 520,
              pageHeight: 300,
              marginTop: 42,
              marginBottom: 42,
              marginLeft: 44,
              marginRight: 44,
              headerText: "UAX #9 BiDi Split-Caret Lab",
              footerText: "stepVisualCaret + Affinity",
            },
          },
        );
        this.initializeSession(
          bidiDoc,
          [],
          { sections: [{}] },
          {
            autoSync: true,
            viewMode: "single",
          },
        );
        // Place caret right at the LTR<->RTL boundary after "LTR " (pos 5)
        this.clients.A.setSelection({ kind: "text", anchor: 5, head: 5, affinity: "forward" });
        const message =
          "BiDi Split-Caret Showcase loaded at LTR<->RTL boundary (pos=5). Toggle Affinity or press ArrowLeft / ArrowRight!";
        this.lastBannerMessage = message;
        return { scenarioId: 4, message };
      }

      case 5: {
        const secProps = {
          ...DEFAULT_SECTION_PROPS,
          pageWidth: 520,
          pageHeight: 280,
          marginTop: 46,
          marginBottom: 46,
          marginLeft: 44,
          marginRight: 44,
          headerText: "Fallback Sec 1 Header",
          footerText: "Fallback Sec 1 Footer",
        };
        const hfDoc = createDocument(
          [
            createParagraph([
              createText("Section 1 (Page 1): Owns header:default with {PAGE}/{NUMPAGES}."),
            ]),
            createParagraph([], {
              sectionProps: { ...secProps, sectionType: "nextPage" },
            }),
            createParagraph([
              createText(
                "Section 2 (Page 2): Inherits header:default via linkToPrevious=true! Edit header or click {PAGE} to test ADR-06 hit-test.",
              ),
            ]),
          ],
          { sectionProps: secProps },
        );
        const headerDoc = createDocument([
          createParagraph([
            createText("Corp Report · Page "),
            createAtom("page_number"),
            createText(" of "),
            createAtom("num_pages"),
          ]),
        ]);
        const footerDoc = createDocument([
          createParagraph([createText("Confidential · Section Subflow")]),
        ]);
        const catalog: HeaderFooterCatalog = {
          sections: [
            {
              slots: {
                "header:default": headerDoc,
                "footer:default": footerDoc,
              },
            },
            {
              linkToPrevious: {
                "header:default": true,
                "footer:default": true,
              },
            },
          ],
        };
        this.initializeSession(hfDoc, [], catalog, {
          autoSync: true,
          viewMode: "single",
        });
        // Enter Header Subflow on Page 2 (index 1, Section 1 inheriting from Section 0)
        this.subflows.A.openSubflowSession(1, "header", "scenario_5_header_subflow");
        const message =
          "Header/Footer Subflow active on Page 2 (Section 2 inheriting Section 1's header:default). Type to edit shared header or toggle Link-to-Previous!";
        this.lastBannerMessage = message;
        return { scenarioId: 5, message };
      }

      case 6: {
        this.resumeLiveTimeline(this.activeClient);
        if (this.subflows[this.activeClient].getActiveSession()) {
          this.subflows[this.activeClient].closeSubflowSession("scenario_6_paste");
        }
        const engine = this.clients[this.activeClient];
        // Ensure we have a clean text selection in paragraph 1
        engine.setSelection({ kind: "text", anchor: 1, head: 1 });
        const pasteRes = this.paste(
          {
            privateJson: "{corrupt_version: 999",
            html: '<p>ReconciledPaste<img data-ref="bad_img" /></p>',
            resources: [
              {
                localRefId: "bad_img",
                bytes: new Uint8Array([0x00, 0x01, 0x02, 0x03]),
                claimedFileName: "fake.png",
              },
            ],
            hostCatalog: {
              styles: [{ styleId: "Heading1", signatureHash: "h1_sig" }],
              numberingIds: [1],
              footnoteIds: ["fn_1"],
              endnoteIds: ["en_1"],
              commentIds: ["cmt_1"],
              bookmarkIds: ["bm_spine"],
            },
            dependencies: {
              styles: [{ styleId: "Heading1", signatureHash: "h1_sig" }],
              referencedStyleIds: ["Heading1"],
              numbering: [{ numId: 1, format: "decimal" }],
              referencedNumberingIds: [1],
              footnotes: [{ id: "fn_1", bodyText: "Inbound footnote" }],
              footnoteRefs: [{ id: "fn_1", paragraphIndex: 0, relOffset: 5 }],
              endnotes: [{ id: "en_1", bodyText: "Inbound endnote" }],
              endnoteRefs: [{ id: "en_1", paragraphIndex: 0, relOffset: 10 }],
              comments: [{ id: "cmt_1", start: 0, end: 10, text: "Review note" }],
              commentRefs: [{ id: "cmt_1", paragraphIndex: 0, relOffset: 10 }],
              bookmarks: [{ id: "bm_spine", start: 0, end: 10 }],
            },
          },
          this.activeClient,
        );

        let message: string;
        if (pasteRes.status === "committed") {
          const remappedBm = pasteRes.remappedBookmarkIds.bm_spine ?? "none";
          const remappedNum = pasteRes.reconciledDependencies.numberingIdMap[1] ?? "none";
          message = `6-Category Paste committed via ${pasteRes.usedCarrier}! Bookmark bm_spine->${remappedBm}, NumId 1->${remappedNum}, Degradations: [${pasteRes.degradations.join(", ")}]`;
        } else if (pasteRes.status === "rejected") {
          message = `Paste rejected [${pasteRes.denialCode}]: ${pasteRes.messageZh}`;
        } else {
          message = pasteRes.message;
        }
        this.lastBannerMessage = message;
        return { scenarioId: 6, message };
      }
    }
  }

  public getPlainText(clientId: ClientId = this.activeClient): string {
    const snap = this.getClientRenderSnapshot(clientId);
    return extractPlainText(snap.doc);
  }

  // --- Internal Helpers ---

  private initializeSession(
    doc: DocumentNode,
    annotations: AnnotationTable,
    catalog: HeaderFooterCatalog,
    opts: { autoSync: boolean; viewMode: CanvasViewMode },
  ): void {
    const clientA = new DocumentEngineCoordinator(doc, annotations, "client_A");
    const clientB = new DocumentEngineCoordinator(doc, annotations, "client_B");
    clientA.setHidePageWhitespace(this.hidePageWhitespace);
    clientB.setHidePageWhitespace(this.hidePageWhitespace);

    this.clients = { A: clientA, B: clientB };
    this.subflows = {
      A: new HeaderFooterSubflowSessionManager(doc, catalog, clientA.getFocusOwner()),
      B: new HeaderFooterSubflowSessionManager(doc, catalog, clientB.getFocusOwner()),
    };
    this.server = new AuthoritativeCollabServer({ doc, annotations });
    this.prevPages = { A: [], B: [] };

    const initSelA = toSelectionCandidate(clientA.getState().selection);
    const initSelB = toSelectionCandidate(clientB.getState().selection);
    this.timelines = {
      A: {
        baselineDoc: doc,
        baselineAnnotations: annotations,
        baselineSelection: initSelA,
        frames: [],
        scrubIndex: null,
        projection: null,
      },
      B: {
        baselineDoc: doc,
        baselineAnnotations: annotations,
        baselineSelection: initSelB,
        frames: [],
        scrubIndex: null,
        projection: null,
      },
    };

    this.activeClient = "A";
    this.autoSync = opts.autoSync;
    this.viewMode = opts.viewMode;
    this.clientOnline = { A: true, B: true };
  }

  private afterLocalMutation(clientId: ClientId): void {
    if (!this.autoSync) return;
    if (!this.clientOnline[clientId]) return;
    this.sendClientToServer(clientId);
    const peer: ClientId = clientId === "A" ? "B" : "A";
    if (this.clientOnline[peer]) {
      this.deliverServerToClient(peer);
    }
  }

  private applyRemoteEnvelopesToClient(
    clientId: ClientId,
    envelopes: readonly WireStepEnvelope[],
  ): void {
    const engine = this.clients[clientId];
    const beforeState = engine.getState();
    const beforeCollab = engine.getCollabState();
    const fresh = envelopes.filter((e) => e.version > beforeCollab.version);
    if (fresh.length === 0) return;

    const hadPeerSteps = fresh.some((e) => e.clientId !== beforeCollab.clientId);
    this.prevPages[clientId] = engine.getLayout().pages;
    engine.receiveRemoteCollabSteps(envelopes);
    const afterState = engine.getState();
    const afterCollab = engine.getCollabState();
    this.subflows[clientId].setHostDocument(afterState.doc);

    if (
      hadPeerSteps &&
      (afterState.doc !== beforeState.doc || afterState.annotations !== beforeState.annotations)
    ) {
      // Exact algebraic step delta transitioning beforeState -> afterState:
      // 1) rollback previous unconfirmed steps in reverse
      // 2) apply fresh authoritative server steps
      // 3) replay surviving rebased unconfirmed local steps
      const forwardSteps: Step[] = [];
      for (let i = beforeCollab.unconfirmed.length - 1; i >= 0; i -= 1) {
        forwardSteps.push(...beforeCollab.unconfirmed[i]!.inverseSteps);
      }
      for (const env of fresh) {
        forwardSteps.push(env.step);
      }
      for (const u of afterCollab.unconfirmed) {
        forwardSteps.push(u.step);
      }
      this.recordTimelineFrame(
        clientId,
        "remote_ot",
        `remote_ot (v${afterCollab.version})`,
        { doc: beforeState.doc, annotations: beforeState.annotations },
        beforeState.selection,
        afterState.selection,
        forwardSteps,
      );
    }
  }

  private recordTimelineFrame(
    clientId: ClientId,
    source: TimelineFrameSource,
    label: string,
    beforeDocState: KernelDocState,
    selectionBefore: CanonicalSelection,
    selectionAfter: CanonicalSelection,
    forwardSteps: readonly Step[],
  ): void {
    if (forwardSteps.length === 0) return;
    const inverseSteps = computeInverseSteps(beforeDocState, forwardSteps);
    this.recordTimelineFrameWithInverses(
      clientId,
      source,
      label,
      selectionBefore,
      selectionAfter,
      forwardSteps,
      inverseSteps,
    );
  }

  private recordTimelineFrameWithInverses(
    clientId: ClientId,
    source: TimelineFrameSource,
    label: string,
    selectionBefore: CanonicalSelection,
    selectionAfter: CanonicalSelection,
    forwardSteps: readonly Step[],
    inverseSteps: readonly Step[],
  ): void {
    const tl = this.timelines[clientId];
    const frameIndex = tl.frames.length + 1;
    tl.frames.push({
      frameIndex,
      source,
      label,
      forwardSteps,
      inverseSteps,
      selectionBefore: toSelectionCandidate(selectionBefore),
      selectionAfter: toSelectionCandidate(selectionAfter),
      stepsSummary: summarizeSteps(forwardSteps),
    });
  }
}
