import commandsSpecJson from "../../spec/commands-and-denials.json" with { type: "json" };
import headerFooterSpecJson from "../../spec/header-footer-subflow.json" with { type: "json" };
import {
  type BlockNode,
  contentSize,
  createDocument,
  createParagraph,
  createSectionBreak,
  createTable,
  createTableCell,
  createTableRow,
  createText,
  type DocumentNode,
  type InlineNode,
  type MarkSet,
} from "../l0-model/index.ts";
import {
  commitSelectionWrite,
  FocusOwnerStatechart,
  type SelectionCandidate,
} from "../l2-selection/index.ts";
import {
  applyFormatPainterMarks as applyFormatPainterMarksL3,
  type CommandExecutionOutcome,
  type CommandId,
  type CommandParams,
  type CommandStateSnapshot,
  type DenialCode,
  evaluateCommandStates,
  executeCommand,
} from "../l3-commands/index.ts";
import type { EngineStateSnapshot } from "../l4-arbitration/index.ts";
import { Slice, type Step } from "../l5-step/index.ts";
import {
  createHistoryState,
  type HistoryState,
  performRedo,
  performUndo,
  recordLocalHistoryTransaction,
} from "../l6-history/index.ts";
import {
  computePageOffsetInSection,
  detectMarginBandDoubleClick,
  extractSectionPropsList,
  type HeaderFooterCatalog,
  type HeaderFooterSlotKey,
  type HeaderFooterSlotVariant,
  hitTestHeaderFooterPoint,
  layoutPageHeaderFooterBands,
  type PageHeaderFooterLayout,
  resolveEffectiveSubflow,
  resolveEffectiveSubflowForSlot,
  type SectionHeaderFooterDef,
  type SubflowKind,
} from "../l8-layout/header-footer.ts";
import {
  DETERMINISTIC_TEXT_MEASURER,
  type HitTestResult,
  type LayoutSnapshot,
  layoutDocument,
  type TextMeasurer,
} from "../l8-layout/index.ts";

export type SubflowSpecificDenialCode = keyof typeof headerFooterSpecJson.denialCodes;
export type SubflowDenialCode = DenialCode | SubflowSpecificDenialCode;

export type SubflowCommandOutcome =
  | Exclude<CommandExecutionOutcome, { readonly status: "denied" }>
  | {
      readonly status: "denied";
      readonly denialCode: SubflowDenialCode;
      readonly messageZh: string;
      readonly diagnostic?: string;
    };

export interface ActiveSubflowSession {
  readonly pageIndex: number;
  readonly sectionIndex: number;
  readonly ownerSectionIndex: number;
  readonly kind: SubflowKind;
  readonly variant: HeaderFooterSlotVariant;
  readonly slotKey: HeaderFooterSlotKey;
  readonly inherited: boolean;
  readonly synthesizedFallback: boolean;
  readonly dirty: boolean;
  readonly surfaceId: string;
  readonly focusEpoch: number;
  readonly state: EngineStateSnapshot;
  readonly history: HistoryState;
}

export type OpenSubflowOutcome =
  | {
      readonly opened: true;
      readonly session: ActiveSubflowSession;
    }
  | {
      readonly opened: false;
      readonly reason: "focus_held_by_external_overlay" | "stale_focus_epoch";
      readonly session: null;
    };

export interface SubflowCloseOutcome {
  readonly closed: boolean;
  readonly reason: string;
  readonly committedOwnerSectionIndex: number | null;
  readonly committedSlotKey: HeaderFooterSlotKey | null;
}

const SURFACE_OWNER_PREFIX = headerFooterSpecJson.surfaceOwnerPrefix;
const SUBFLOW_OVERLAY_OWNER_PREFIX = `overlay:${SURFACE_OWNER_PREFIX}`;
const FORBIDDEN_COMMANDS: Readonly<Record<string, SubflowSpecificDenialCode>> =
  headerFooterSpecJson.forbiddenCommands as Readonly<Record<string, SubflowSpecificDenialCode>>;

function syncHostGovernanceFlags(subflowDoc: DocumentNode, hostDoc: DocumentNode): DocumentNode {
  const nextReadOnly = Boolean(hostDoc.attrs.readOnly);
  const nextTrackRevisions = Boolean(hostDoc.attrs.trackRevisions);
  if (
    Boolean(subflowDoc.attrs.readOnly) === nextReadOnly &&
    Boolean(subflowDoc.attrs.trackRevisions) === nextTrackRevisions
  ) {
    return subflowDoc;
  }
  return {
    ...subflowDoc,
    attrs: {
      ...subflowDoc.attrs,
      readOnly: nextReadOnly,
      trackRevisions: nextTrackRevisions,
    },
  };
}

function cloneInlineNode(node: InlineNode): InlineNode {
  if (node.kind === "text") {
    return createText(node.text, node.marks);
  }
  return {
    kind: node.kind,
    id: `${node.id}_clone`,
    attrs: { ...node.attrs },
    marks: [...node.marks],
  };
}

function cloneBlockNode(block: BlockNode): BlockNode {
  if (block.kind === "paragraph") {
    return createParagraph(block.children.map(cloneInlineNode), { ...block.attrs });
  }
  if (block.kind === "section_break") {
    return createSectionBreak({ ...block.attrs.sectionProps });
  }
  return createTable(
    block.children.map((row) =>
      createTableRow(
        row.children.map((cell) =>
          createTableCell(cell.children.map(cloneBlockNode), { ...cell.attrs }),
        ),
        { ...row.attrs },
      ),
    ),
    { ...block.attrs },
  );
}

function cloneDocumentNode(doc: DocumentNode): DocumentNode {
  return createDocument(doc.children.map(cloneBlockNode), {
    sectionProps: { ...doc.attrs.sectionProps },
    ...(doc.attrs.trackRevisions !== undefined ? { trackRevisions: doc.attrs.trackRevisions } : {}),
    ...(doc.attrs.readOnly !== undefined ? { readOnly: doc.attrs.readOnly } : {}),
  });
}

function parseSlotKey(slotKey: HeaderFooterSlotKey): {
  readonly kind: SubflowKind;
  readonly variant: HeaderFooterSlotVariant;
} {
  const [kind, variant] = slotKey.split(":") as [SubflowKind, HeaderFooterSlotVariant];
  return { kind, variant };
}

/**
 * Builds the canonical L5 replacement step(s) transitioning `prevDoc` to `nextDoc`
 * for subflow zone synchronization without exposing L0 `nodeSize` or L5 `Slice` to outer UI shells.
 */
export function buildSubflowSyncReplaceSteps(
  prevDoc: DocumentNode | undefined,
  nextDoc: DocumentNode,
): readonly Step[] {
  const prevEnd = prevDoc ? contentSize(prevDoc) : 2;
  return [
    {
      kind: "replace",
      from: 0,
      to: prevEnd,
      slice: new Slice(nextDoc.children, 0, 0),
    },
  ];
}

function updateCatalogSlot(
  catalog: HeaderFooterCatalog,
  ownerSectionIndex: number,
  slotKey: HeaderFooterSlotKey,
  nextSubflowDoc: DocumentNode,
): HeaderFooterCatalog {
  const nextSections: SectionHeaderFooterDef[] = [...catalog.sections];
  while (nextSections.length <= ownerSectionIndex) {
    nextSections.push({});
  }
  const target = nextSections[ownerSectionIndex]!;
  nextSections[ownerSectionIndex] = {
    ...target,
    slots: {
      ...target.slots,
      [slotKey]: nextSubflowDoc,
    },
  };
  return {
    ...catalog,
    sections: nextSections,
  };
}

/**
 * Interactive Header/Footer Subflow Session Manager (L1 Input & Coordinator Shell).
 * Coordinates focus handoff between body and margin-band subflows via `FocusOwnerStatechart`,
 * enforces section `linkToPrevious` owner-slot editing and detachment, and routes editing
 * commands & Undo/Redo through L3/L6 with Fail-Closed guards.
 */
export class HeaderFooterSubflowSessionManager {
  private hostDoc: DocumentNode;
  private hostLayout: LayoutSnapshot;
  private catalog: HeaderFooterCatalog;
  private readonly focusOwner: FocusOwnerStatechart;
  private measurer: TextMeasurer;
  private activeSession: ActiveSubflowSession | null = null;

  public constructor(
    hostDoc: DocumentNode,
    initialCatalog: HeaderFooterCatalog = { sections: [{}] },
    focusOwner: FocusOwnerStatechart = new FocusOwnerStatechart(),
    measurer: TextMeasurer = DETERMINISTIC_TEXT_MEASURER,
  ) {
    this.hostDoc = hostDoc;
    this.measurer = measurer;
    this.hostLayout = layoutDocument(hostDoc, null, null, this.measurer);
    this.catalog = initialCatalog;
    this.focusOwner = focusOwner;
  }

  public getTextMeasurer(): TextMeasurer {
    return this.measurer;
  }

  public setTextMeasurer(measurer: TextMeasurer): void {
    this.measurer = measurer;
    this.hostLayout = layoutDocument(this.hostDoc, null, null, this.measurer);
  }

  public getHostDocument(): DocumentNode {
    return this.hostDoc;
  }

  public getHostLayout(): LayoutSnapshot {
    return this.hostLayout;
  }

  public getCatalog(): HeaderFooterCatalog {
    return this.catalog;
  }

  public getFocusOwner(): FocusOwnerStatechart {
    return this.focusOwner;
  }

  public getActiveSession(): ActiveSubflowSession | null {
    return this.activeSession;
  }

  public setHostDocument(nextHostDoc: DocumentNode): void {
    this.hostDoc = nextHostDoc;
    this.hostLayout = layoutDocument(nextHostDoc, this.hostLayout, null, this.measurer);
    if (this.activeSession) {
      const syncedDoc = syncHostGovernanceFlags(this.activeSession.state.doc, nextHostDoc);
      if (syncedDoc !== this.activeSession.state.doc) {
        this.activeSession = {
          ...this.activeSession,
          state: {
            ...this.activeSession.state,
            doc: syncedDoc,
          },
        };
      }
    }
  }

  /**
   * Atomically replaces the host document and optional subflow catalog,
   * force-closing any active subflow session cleanly (for New Blank / Open / Import / Snapshot).
   */
  public loadHostState(nextHostDoc: DocumentNode, catalog?: HeaderFooterCatalog): void {
    if (this.activeSession) {
      this.focusOwner.handBack(this.activeSession.focusEpoch, "load_host_state");
      this.activeSession = null;
    }
    this.hostDoc = nextHostDoc;
    this.catalog = catalog ?? { sections: [{}] };
    this.hostLayout = layoutDocument(nextHostDoc, null, null, this.measurer);
  }

  /**
   * Applies a remote committed subflow slot document onto the catalog and reloads host state
   * cleanly without requiring outer sync controllers to manipulate `HeaderFooterCatalog` directly.
   */
  public applyRemoteSubflowSlot(
    sectionIndex: number,
    slotKey: HeaderFooterSlotKey,
    doc: DocumentNode,
    hostDoc: DocumentNode = this.hostDoc,
  ): void {
    const nextCatalog = updateCatalogSlot(this.catalog, sectionIndex, slotKey, doc);
    this.loadHostState(hostDoc, nextCatalog);
  }

  public evaluateSubflowCommandStates(): CommandStateSnapshot | null {
    if (!this.activeSession) return null;
    const syncedDoc = syncHostGovernanceFlags(this.activeSession.state.doc, this.hostDoc);
    return evaluateCommandStates({
      ...this.activeSession.state,
      doc: syncedDoc,
    });
  }

  /**
   * Computes header & footer margin-band layouts for `pageIndex`, substituting `{PAGE}` and `{NUMPAGES}`.
   */
  public layoutPageBands(pageIndex: number): PageHeaderFooterLayout {
    const clampedPageIdx = Math.max(0, Math.min(this.hostLayout.pages.length - 1, pageIndex));
    const pageBox = this.hostLayout.pages[clampedPageIdx]!;
    const pageOffsetInSection = computePageOffsetInSection(this.hostLayout.pages, clampedPageIdx);
    const sectionPropsList = extractSectionPropsList(this.hostDoc);

    const resolvedHeader = resolveEffectiveSubflow(
      this.catalog,
      sectionPropsList,
      pageBox.sectionIndex,
      pageOffsetInSection,
      pageBox.displayPageNumber,
      "header",
    );
    const resolvedFooter = resolveEffectiveSubflow(
      this.catalog,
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
      this.hostLayout.pages.length,
      this.measurer,
    );
  }

  /**
   * Enters an editing session for the header or footer band on `(pageIndex, kind)`.
   * Resolves the authoritative owner section via `linkToPrevious` inheritance so editing a linked
   * section updates its upstream owner slot (matching Word semantics).
   * Fail-Closed refuses to steal focus if an external non-subflow overlay holds focus.
   */
  public openSubflowSession(
    pageIndex: number,
    kind: SubflowKind,
    cause?: string,
  ): OpenSubflowOutcome {
    const currentFocus = this.focusOwner.getSnapshot();
    if (
      currentFocus.owner.startsWith("overlay:") &&
      !currentFocus.owner.startsWith(SUBFLOW_OVERLAY_OWNER_PREFIX)
    ) {
      return {
        opened: false,
        reason: "focus_held_by_external_overlay",
        session: null,
      };
    }

    if (this.activeSession) {
      if (currentFocus.owner === "document_surface") {
        // Focus has already returned to document_surface (e.g. after a modal closed);
        // retire the superseded session cleanly without stealing focus.
        const { ownerSectionIndex, slotKey, state, dirty, synthesizedFallback } =
          this.activeSession;
        if (dirty || !synthesizedFallback) {
          this.catalog = updateCatalogSlot(this.catalog, ownerSectionIndex, slotKey, state.doc);
        }
        this.activeSession = null;
      } else {
        const closeRes = this.closeSubflowSession("switch_subflow");
        if (!closeRes.closed) {
          return {
            opened: false,
            reason: "stale_focus_epoch",
            session: null,
          };
        }
      }
    }

    const clampedPageIdx = Math.max(0, Math.min(this.hostLayout.pages.length - 1, pageIndex));
    const pageBox = this.hostLayout.pages[clampedPageIdx]!;
    const pageOffsetInSection = computePageOffsetInSection(this.hostLayout.pages, clampedPageIdx);
    const sectionPropsList = extractSectionPropsList(this.hostDoc);

    const resolved = resolveEffectiveSubflow(
      this.catalog,
      sectionPropsList,
      pageBox.sectionIndex,
      pageOffsetInSection,
      pageBox.displayPageNumber,
      kind,
    );

    const surfaceId = `${SURFACE_OWNER_PREFIX}${kind}:sec${resolved.ownerSectionIndex}:${resolved.variant}`;
    const focusEpoch = this.focusOwner.holdSurface(
      surfaceId,
      cause ?? (kind === "header" ? "double_click_header" : "double_click_footer"),
    );

    const syncedSubflowDoc = syncHostGovernanceFlags(resolved.subflowDoc, this.hostDoc);
    const initialSelection = commitSelectionWrite(
      syncedSubflowDoc,
      { kind: "text", anchor: 1, head: 1 },
      "init",
    );

    const session: ActiveSubflowSession = {
      pageIndex: clampedPageIdx,
      sectionIndex: pageBox.sectionIndex,
      ownerSectionIndex: resolved.ownerSectionIndex,
      kind,
      variant: resolved.variant,
      slotKey: resolved.slotKey,
      inherited: resolved.inherited,
      synthesizedFallback: resolved.synthesizedFallback,
      dirty: false,
      surfaceId,
      focusEpoch,
      state: {
        revision: 0,
        doc: syncedSubflowDoc,
        annotations: [],
        selection: initialSelection,
      },
      history: createHistoryState(),
    };

    this.activeSession = session;
    return { opened: true, session };
  }

  /**
   * Routes a page-local double-click to enter header/footer subflow or return focus to body.
   */
  public handlePageDoubleClick(
    pageIndex: number,
    pageLocalX: number,
    pageLocalY: number,
  ): {
    readonly target: "header" | "footer" | "body";
    readonly session: ActiveSubflowSession | null;
  } {
    const clampedPageIdx = Math.max(0, Math.min(this.hostLayout.pages.length - 1, pageIndex));
    const pageBox = this.hostLayout.pages[clampedPageIdx]!;
    const zone = detectMarginBandDoubleClick(pageBox, pageLocalX, pageLocalY);
    if (zone === "body") {
      if (this.activeSession) {
        this.closeSubflowSession("double_click_body");
      }
      return { target: "body", session: this.activeSession };
    }
    const openRes = this.openSubflowSession(
      clampedPageIdx,
      zone,
      zone === "header" ? "double_click_header" : "double_click_footer",
    );
    return { target: zone, session: openRes.opened ? openRes.session : null };
  }

  /**
   * Toggles section `linkToPrevious` on `(sectionIndex, slotKey)`:
   * - Setting `false` detaches & clones the currently effective subflow doc into `sectionIndex`,
   *   preserving rendered content while isolating subsequent edits from upstream sections.
   * - Setting `true` re-links `sectionIndex > 0` to its previous section (section 0 is always unlinked).
   */
  public setLinkToPrevious(
    sectionIndex: number,
    slotKey: HeaderFooterSlotKey,
    linked: boolean,
  ): HeaderFooterCatalog {
    const safeSec = Math.max(0, sectionIndex);
    const effectiveLinked = safeSec === 0 ? false : linked;
    const nextSections: SectionHeaderFooterDef[] = [...this.catalog.sections];
    while (nextSections.length <= safeSec) {
      nextSections.push({});
    }

    const existing = nextSections[safeSec]!;
    const { kind } = parseSlotKey(slotKey);

    if (!effectiveLinked) {
      const sectionPropsList = extractSectionPropsList(this.hostDoc);
      const resolved = resolveEffectiveSubflowForSlot(
        this.catalog,
        sectionPropsList,
        safeSec,
        slotKey,
      );
      const detachedClone = cloneDocumentNode(resolved.subflowDoc);

      nextSections[safeSec] = {
        ...existing,
        linkToPrevious: {
          ...existing.linkToPrevious,
          [slotKey]: false,
        },
        slots: {
          ...existing.slots,
          [slotKey]: detachedClone,
        },
      };
    } else {
      const nextSlots = { ...existing.slots };
      delete nextSlots[slotKey];
      nextSections[safeSec] = {
        ...existing,
        linkToPrevious: {
          ...existing.linkToPrevious,
          [slotKey]: true,
        },
        slots: nextSlots,
      };
    }

    this.catalog = {
      ...this.catalog,
      sections: nextSections,
    };

    // Re-anchor active session whenever an upstream or same section's linkToPrevious changes
    // (safeSec <= activeSession.sectionIndex can shift activeSession's effective ownerSectionIndex).
    if (
      this.activeSession &&
      safeSec <= this.activeSession.sectionIndex &&
      this.activeSession.slotKey === slotKey
    ) {
      const pageBox = this.hostLayout.pages[this.activeSession.pageIndex]!;
      const pageOffsetInSection = computePageOffsetInSection(
        this.hostLayout.pages,
        this.activeSession.pageIndex,
      );
      const resolvedAfter = resolveEffectiveSubflow(
        this.catalog,
        extractSectionPropsList(this.hostDoc),
        this.activeSession.sectionIndex,
        pageOffsetInSection,
        pageBox.displayPageNumber,
        kind,
      );
      const nextSurfaceId = `${SURFACE_OWNER_PREFIX}${kind}:sec${resolvedAfter.ownerSectionIndex}:${resolvedAfter.variant}`;
      const ownerOrSurfaceChanged =
        resolvedAfter.ownerSectionIndex !== this.activeSession.ownerSectionIndex ||
        nextSurfaceId !== this.activeSession.surfaceId;

      let nextFocusEpoch = this.activeSession.focusEpoch;
      if (
        ownerOrSurfaceChanged &&
        this.focusOwner.getSnapshot().epoch === this.activeSession.focusEpoch
      ) {
        nextFocusEpoch = this.focusOwner.holdSurface(nextSurfaceId, "reanchor_link_to_previous");
      }

      const syncedDoc = syncHostGovernanceFlags(resolvedAfter.subflowDoc, this.hostDoc);
      const sel = commitSelectionWrite(syncedDoc, { kind: "text", anchor: 1, head: 1 }, "init");
      this.activeSession = {
        ...this.activeSession,
        ownerSectionIndex: resolvedAfter.ownerSectionIndex,
        inherited: resolvedAfter.inherited,
        synthesizedFallback: resolvedAfter.synthesizedFallback,
        dirty: false,
        surfaceId: nextSurfaceId,
        focusEpoch: nextFocusEpoch,
        state: {
          revision: this.activeSession.state.revision + 1,
          doc: syncedDoc,
          annotations: [],
          selection: sel,
        },
        history: createHistoryState(),
      };
    }

    return this.catalog;
  }

  public setSubflowSelection(candidate: SelectionCandidate): void {
    if (!this.activeSession) return;
    const sel = commitSelectionWrite(this.activeSession.state.doc, candidate, "keyboard_nav");
    this.activeSession = {
      ...this.activeSession,
      state: {
        ...this.activeSession.state,
        selection: sel,
      },
    };
  }

  /**
   * Clicks a page-local point inside the active header/footer band, honoring ADR-06 dynamic field snap.
   */
  public clickSubflowPoint(pageLocalX: number, pageLocalY: number): HitTestResult | null {
    if (!this.activeSession) return null;
    const bands = this.layoutPageBands(this.activeSession.pageIndex);
    const band = this.activeSession.kind === "header" ? bands.header : bands.footer;
    const hit = hitTestHeaderFooterPoint(band, pageLocalX, pageLocalY, this.measurer);
    const sel = commitSelectionWrite(
      this.activeSession.state.doc,
      { kind: "text", anchor: hit.pos, head: hit.pos, affinity: hit.affinity },
      "pointer_hit",
    );
    this.activeSession = {
      ...this.activeSession,
      state: {
        ...this.activeSession.state,
        selection: sel,
      },
    };
    return hit;
  }

  /**
   * Dispatches an editing command inside the active header/footer subflow session.
   * Fail-Closed rejects `READ_ONLY_DOCUMENT` (from host body doc) and forbidden structural
   * commands (`insert_section_break` -> `SECTION_BREAK_IN_SUBFLOW_FORBIDDEN`).
   */
  public dispatchSubflowCommand(
    commandId: CommandId,
    params?: CommandParams,
  ): SubflowCommandOutcome {
    if (!this.activeSession) {
      return {
        status: "denied",
        denialCode: "NO_ACTIVE_SUBFLOW_SESSION",
        messageZh: headerFooterSpecJson.denialCodes.NO_ACTIVE_SUBFLOW_SESSION.messageZh,
        diagnostic: "Cannot dispatch subflow command without an active header/footer session.",
      };
    }

    if (this.hostDoc.attrs.readOnly === true) {
      return {
        status: "denied",
        denialCode: "READ_ONLY_DOCUMENT",
        messageZh: commandsSpecJson.denialCodes.READ_ONLY_DOCUMENT.messageZh,
        diagnostic: "Host document is read-only; header/footer subflow mutation rejected.",
      };
    }

    const forbiddenDenial = FORBIDDEN_COMMANDS[commandId];
    if (forbiddenDenial !== undefined) {
      return {
        status: "denied",
        denialCode: forbiddenDenial,
        messageZh: headerFooterSpecJson.denialCodes[forbiddenDenial].messageZh,
        diagnostic: `Command '${commandId}' is forbidden inside header/footer subflows.`,
      };
    }

    const syncedBeforeDoc = syncHostGovernanceFlags(this.activeSession.state.doc, this.hostDoc);
    const beforeState: EngineStateSnapshot =
      syncedBeforeDoc === this.activeSession.state.doc
        ? this.activeSession.state
        : { ...this.activeSession.state, doc: syncedBeforeDoc };
    const outcome = executeCommand(beforeState, commandId, params);
    return this.commitSubflowOutcome(beforeState, commandId, outcome);
  }

  private commitSubflowOutcome(
    beforeState: EngineStateSnapshot,
    commandId: CommandId,
    outcome: CommandExecutionOutcome,
  ): SubflowCommandOutcome {
    if (!this.activeSession) return outcome;
    if (outcome.status === "executed") {
      const tr = outcome.transaction;
      const nextHistory = recordLocalHistoryTransaction(
        this.activeSession.history,
        { doc: beforeState.doc, annotations: beforeState.annotations },
        beforeState.selection,
        tr.after.selection,
        tr.steps,
        commandId,
        tr.historyCoalesce,
      );

      this.activeSession = {
        ...this.activeSession,
        dirty: true,
        state: tr.after,
        history: nextHistory,
      };
      this.catalog = updateCatalogSlot(
        this.catalog,
        this.activeSession.ownerSectionIndex,
        this.activeSession.slotKey,
        tr.after.doc,
      );
    } else if (outcome.status === "selection_only") {
      this.activeSession = {
        ...this.activeSession,
        state: outcome.nextState,
      };
    }

    return outcome;
  }

  public undoSubflow(): boolean {
    if (!this.activeSession || this.hostDoc.attrs.readOnly === true) return false;
    const beforeDocState = {
      doc: this.activeSession.state.doc,
      annotations: this.activeSession.state.annotations,
    };
    const pop = performUndo(
      this.activeSession.history,
      beforeDocState,
      this.activeSession.state.selection,
      false,
    );
    if (!pop.performed) return false;

    const nextState: EngineStateSnapshot = {
      revision: this.activeSession.state.revision + 1,
      doc: pop.doc,
      annotations: pop.annotations,
      selection: pop.selection,
    };
    this.activeSession = {
      ...this.activeSession,
      dirty: true,
      state: nextState,
      history: pop.history,
    };
    this.catalog = updateCatalogSlot(
      this.catalog,
      this.activeSession.ownerSectionIndex,
      this.activeSession.slotKey,
      pop.doc,
    );
    return true;
  }

  public redoSubflow(): boolean {
    if (!this.activeSession || this.hostDoc.attrs.readOnly === true) return false;
    const beforeDocState = {
      doc: this.activeSession.state.doc,
      annotations: this.activeSession.state.annotations,
    };
    const pop = performRedo(
      this.activeSession.history,
      beforeDocState,
      this.activeSession.state.selection,
    );
    if (!pop.performed) return false;

    const nextState: EngineStateSnapshot = {
      revision: this.activeSession.state.revision + 1,
      doc: pop.doc,
      annotations: pop.annotations,
      selection: pop.selection,
    };
    this.activeSession = {
      ...this.activeSession,
      dirty: true,
      state: nextState,
      history: pop.history,
    };
    this.catalog = updateCatalogSlot(
      this.catalog,
      this.activeSession.ownerSectionIndex,
      this.activeSession.slotKey,
      pop.doc,
    );
    return true;
  }

  /**
   * Closes the active subflow session, commits the updated `subflowDoc` into `HeaderFooterCatalog`,
   * and hands focus back cleanly via `FocusOwnerStatechart.handBack(epoch, cause)`.
   * If `expectedEpoch` is provided and does not match the current focus epoch, the stale handBack
   * is rejected without stealing focus or closing the active session.
   */
  public closeSubflowSession(
    cause = "double_click_body",
    expectedEpoch?: number,
  ): SubflowCloseOutcome {
    if (!this.activeSession) {
      if (expectedEpoch !== undefined) {
        this.focusOwner.handBack(expectedEpoch, cause);
      }
      return {
        closed: false,
        reason: "no_active_session",
        committedOwnerSectionIndex: null,
        committedSlotKey: null,
      };
    }

    const epochToVerify = expectedEpoch ?? this.activeSession.focusEpoch;
    const currentFocusEpoch = this.focusOwner.getSnapshot().epoch;
    if (epochToVerify !== currentFocusEpoch) {
      // Delegate to FocusOwnerStatechart.handBack so stale epoch is verified and ignored safely.
      this.focusOwner.handBack(epochToVerify, cause);
      return {
        closed: false,
        reason: "stale_focus_epoch",
        committedOwnerSectionIndex: null,
        committedSlotKey: null,
      };
    }

    const { ownerSectionIndex, slotKey, state, dirty, synthesizedFallback } = this.activeSession;
    const shouldCommit = dirty || !synthesizedFallback;
    if (shouldCommit) {
      this.catalog = updateCatalogSlot(this.catalog, ownerSectionIndex, slotKey, state.doc);
    }
    this.focusOwner.handBack(epochToVerify, cause);
    this.activeSession = null;

    return {
      closed: true,
      reason: cause,
      committedOwnerSectionIndex: shouldCommit ? ownerSectionIndex : null,
      committedSlotKey: shouldCommit ? slotKey : null,
    };
  }

  /**
   * Synchronizes the active subflow selection's inline marks with `targetMarks`
   * through the single L3 `applyFormatPainterMarks` exit as ONE atomic transaction
   * (single subflow Undo/Redo step).
   */
  public applySubflowFormatPainterMarks(targetMarks: MarkSet): SubflowCommandOutcome {
    if (!this.activeSession) {
      return {
        status: "denied",
        denialCode: "NO_ACTIVE_SUBFLOW_SESSION",
        messageZh: headerFooterSpecJson.denialCodes.NO_ACTIVE_SUBFLOW_SESSION.messageZh,
        diagnostic: "Cannot apply format painter marks without an active header/footer session.",
      };
    }
    const forbiddenDenial = FORBIDDEN_COMMANDS.set_mark;
    if (forbiddenDenial !== undefined) {
      return {
        status: "denied",
        denialCode: forbiddenDenial,
        messageZh: headerFooterSpecJson.denialCodes[forbiddenDenial].messageZh,
        diagnostic: "Command 'set_mark' is forbidden inside header/footer subflows.",
      };
    }
    const syncedBeforeDoc = syncHostGovernanceFlags(this.activeSession.state.doc, this.hostDoc);
    const beforeState: EngineStateSnapshot =
      syncedBeforeDoc === this.activeSession.state.doc
        ? this.activeSession.state
        : { ...this.activeSession.state, doc: syncedBeforeDoc };
    const outcome = applyFormatPainterMarksL3(beforeState, targetMarks);
    return this.commitSubflowOutcome(beforeState, "set_mark", outcome);
  }
}
