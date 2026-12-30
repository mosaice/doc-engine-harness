import commandsSpecJson from "../../spec/commands-and-denials.json" with { type: "json" };
import {
  type AnnotationEntry,
  type AnnotationKind,
  allocateNodeId,
  type BlockNode,
  canonicalizeMarks,
  collectCommentRefPositions,
  contentSize,
  createAtom,
  createParagraph,
  createTable,
  createTableCell,
  createTableRow,
  createText,
  type DocumentNode,
  extractMarksAtPos,
  type FloatingObstacleSpec,
  type InlineAtomKind,
  isTwoStepDeleteKind,
  MARK_ORDER,
  type MarkSet,
  type MarkType,
  nodeSize,
  type ParagraphAttrs,
  type ParagraphNode,
  resolvePos,
  type SectionBreakType,
  type SectionProps,
  type TableRowNode,
} from "../l0-model/index.ts";
import {
  type CanonicalSelection,
  commitSelectionWrite,
  findAncestorOfKind,
  inspectMixedTableSelection,
  type MixedTableSelectionInfo,
  type SelectionCandidate,
} from "../l2-selection/index.ts";
import {
  buildCellClearFourStepPlan,
  type EngineStateSnapshot,
  evaluateCommandAdmission,
  type SealedTransaction,
  sealTransaction,
} from "../l4-arbitration/index.ts";
import { applyStep, Slice, type Step } from "../l5-step/index.ts";
import type {
  CommandEvaluationItem,
  CommandId,
  CommandStateSnapshot,
  DenialCode,
} from "./contracts.ts";

export type CommandExecutionOutcome =
  | {
      readonly status: "executed";
      readonly transaction: SealedTransaction;
      readonly nextState: EngineStateSnapshot;
    }
  | {
      readonly status: "selection_only";
      readonly nextState: EngineStateSnapshot;
    }
  | {
      readonly status: "noop";
      readonly nextState: EngineStateSnapshot;
    }
  | {
      readonly status: "denied";
      readonly denialCode: DenialCode;
      readonly messageZh: string;
      readonly diagnostic?: string;
    };

export type CommandParams =
  | { readonly text: string }
  | { readonly sectionType?: SectionBreakType }
  | { readonly align: "left" | "center" | "right" }
  | { readonly level: 0 | 1 | 2 }
  | { readonly listNumId?: number }
  | { readonly rows?: number; readonly cols?: number }
  | { readonly position?: "above" | "below" }
  | {
      readonly id?: string;
      readonly width?: number;
      readonly height?: number;
      readonly offsetY?: number;
    }
  | {
      readonly annotationKind: AnnotationKind;
      readonly text?: string;
      readonly id?: string;
    }
  | { readonly id: string }
  | undefined;

export type RemovalOwnerRoute =
  | { readonly owner: "table_cells_clear"; readonly cellPositions: readonly number[] }
  | { readonly owner: "two_step_field_select"; readonly fieldPos: number }
  | { readonly owner: "mixed_table_rows_remove"; readonly mixed: MixedTableSelectionInfo }
  | { readonly owner: "range_remove"; readonly from: number; readonly to: number }
  | { readonly owner: "adjacent_unit_remove"; readonly from: number; readonly to: number }
  | { readonly owner: "boundary_noop" };

/**
 * Decomposes a mixed body <-> table selection (`composeTableBodySelection`, Domain 02 §2.4)
 * into balanced container-level `ReplaceStep`s in reverse document order so `<p>` and `<table>`
 * are never directly cross-stitched at mismatched depths.
 */
function compileMixedTableRemovalSteps(mixed: MixedTableSelectionInfo): {
  readonly steps: readonly Step[];
  readonly landingCaretPos: number;
} {
  const steps: Step[] = [];

  if (mixed.bodyIsBeforeTable) {
    // 1. Table rows (or whole table if all rows covered)
    if (mixed.coversEntireTable) {
      steps.push({
        kind: "replace",
        from: mixed.tableOpenPos,
        to: mixed.tableClosePos,
        slice: Slice.EMPTY,
      });
    } else {
      steps.push({
        kind: "replace",
        from: mixed.tableOpenPos + 1,
        to: mixed.rowEnd,
        slice: Slice.EMPTY,
      });
    }
    // 2. Any full blocks strictly between body paragraph close and table open
    if (mixed.paraClosePos < mixed.tableOpenPos) {
      steps.push({
        kind: "replace",
        from: mixed.paraClosePos,
        to: mixed.tableOpenPos,
        slice: Slice.EMPTY,
      });
    }
    // 3. Selected tail inside body paragraph
    if (mixed.bodyPos < mixed.paraClosePos - 1) {
      steps.push({
        kind: "replace",
        from: mixed.bodyPos,
        to: mixed.paraClosePos - 1,
        slice: Slice.EMPTY,
      });
    }
    return { steps, landingCaretPos: mixed.bodyPos };
  }

  // Table is BEFORE body paragraph: emit in reverse order (body head -> middle blocks -> table rows)
  if (mixed.bodyPos > mixed.paraOpenPos + 1) {
    steps.push({
      kind: "replace",
      from: mixed.paraOpenPos + 1,
      to: mixed.bodyPos,
      slice: Slice.EMPTY,
    });
  }
  const removedMiddle = Math.max(0, mixed.paraOpenPos - mixed.tableClosePos);
  if (removedMiddle > 0) {
    steps.push({
      kind: "replace",
      from: mixed.tableClosePos,
      to: mixed.paraOpenPos,
      slice: Slice.EMPTY,
    });
  }
  let removedTableTokens: number;
  if (mixed.coversEntireTable) {
    removedTableTokens = mixed.tableClosePos - mixed.tableOpenPos;
    steps.push({
      kind: "replace",
      from: mixed.tableOpenPos,
      to: mixed.tableClosePos,
      slice: Slice.EMPTY,
    });
  } else {
    removedTableTokens = mixed.tableClosePos - 1 - mixed.rowPos;
    steps.push({
      kind: "replace",
      from: mixed.rowPos,
      to: mixed.tableClosePos - 1,
      slice: Slice.EMPTY,
    });
  }
  const landingCaretPos = mixed.paraOpenPos - removedMiddle - removedTableTokens + 1;
  return { steps, landingCaretPos };
}

/**
 * Single unified removal router (`routeSelectionRemoval`, Domain 03 §2.2).
 * Shared across `Backspace`, `Delete`, `Cut`, and typing/Enter replacement pre-deletion!
 */
export function routeSelectionRemoval(
  state: EngineStateSnapshot,
  direction: "backward" | "forward",
): RemovalOwnerRoute {
  const { doc, selection } = state;

  if (selection.kind === "cell") {
    return { owner: "table_cells_clear", cellPositions: selection.cellPositions };
  }

  if (selection.kind === "node") {
    return { owner: "range_remove", from: selection.from, to: selection.to };
  }

  if (!selection.empty) {
    const mixed = inspectMixedTableSelection(doc, selection.anchor, selection.head);
    if (mixed) {
      return { owner: "mixed_table_rows_remove", mixed };
    }
    return { owner: "range_remove", from: selection.from, to: selection.to };
  }

  // Collapsed caret
  const pos = selection.from;
  const $pos = resolvePos(doc, pos);

  if (direction === "backward") {
    // 1. Two-step dynamic field deletion (Domain 06 R5): first Backspace selects field, second deletes
    if (
      $pos.nodeBefore &&
      $pos.nodeBefore.kind !== "text" &&
      isTwoStepDeleteKind($pos.nodeBefore.kind)
    ) {
      return { owner: "two_step_field_select", fieldPos: pos - nodeSize($pos.nodeBefore) };
    }

    // 2. Inside paragraph with preceding inline content
    if ($pos.parent.kind === "paragraph" && $pos.parentOffset > 0) {
      if ($pos.nodeBefore && $pos.nodeBefore.kind === "text") {
        // Step back over UTF-16 surrogate pair (UAX #29 basic astral code-point safety)
        const txt = $pos.nodeBefore.text;
        const low = txt.charCodeAt(txt.length - 1);
        const charLen = low >= 0xdc00 && low <= 0xdfff && txt.length >= 2 ? 2 : 1;
        return { owner: "adjacent_unit_remove", from: pos - charLen, to: pos };
      }
      const prevSize = $pos.nodeBefore ? nodeSize($pos.nodeBefore) : 1;
      return { owner: "adjacent_unit_remove", from: pos - prevSize, to: pos };
    }

    // 3. At start of paragraph (`parentOffset === 0`): check previous sibling block in same parent container
    if ($pos.parent.kind === "paragraph" && $pos.depth >= 1) {
      const containerFrame = $pos.path[$pos.depth - 1]!;
      const blockIdx = containerFrame.childIndex;
      if (blockIdx > 0) {
        const prevBlock = containerFrame.node.children[blockIdx - 1]!;
        if (prevBlock.kind === "paragraph") {
          // Join with previous paragraph by deleting `</p><p>` (2 tokens: `[pos - 2, pos]`)
          return { owner: "adjacent_unit_remove", from: pos - 2, to: pos };
        }
      }
    }
    return { owner: "boundary_noop" };
  }

  // Forward (`Delete`)
  if (
    $pos.nodeAfter &&
    $pos.nodeAfter.kind !== "text" &&
    isTwoStepDeleteKind($pos.nodeAfter.kind)
  ) {
    return { owner: "two_step_field_select", fieldPos: pos };
  }

  if (
    $pos.parent.kind === "paragraph" &&
    $pos.parentOffset < $pos.parent.children.reduce((acc, c) => acc + nodeSize(c), 0)
  ) {
    if ($pos.nodeAfter && $pos.nodeAfter.kind === "text") {
      const cp = $pos.nodeAfter.text.codePointAt(0)!;
      const charLen = cp > 0xffff ? 2 : 1;
      return { owner: "adjacent_unit_remove", from: pos, to: pos + charLen };
    }
    const nextSize = $pos.nodeAfter ? nodeSize($pos.nodeAfter) : 1;
    return { owner: "adjacent_unit_remove", from: pos, to: pos + nextSize };
  }

  // At end of paragraph: join with next paragraph if next sibling is a paragraph
  if ($pos.parent.kind === "paragraph" && $pos.depth >= 1) {
    const containerFrame = $pos.path[$pos.depth - 1]!;
    const blockIdx = containerFrame.childIndex;
    if (blockIdx + 1 < containerFrame.node.children.length) {
      const nextBlock = containerFrame.node.children[blockIdx + 1]!;
      if (nextBlock.kind === "paragraph") {
        // Note (Domain 02 §4.1 Word Rule 4): if current paragraph carries a section break,
        // forward Delete consumes the section break carrier / merges into following section cleanly.
        return { owner: "adjacent_unit_remove", from: pos, to: pos + 2 };
      }
      // Domain 05 §2.3 R3: Empty paragraph immediately before a table + Delete -> delete empty para & move into first cell
      if (nextBlock.kind === "table" && $pos.parent.children.length === 0) {
        return { owner: "range_remove", from: pos - 1, to: pos + 1 };
      }
    }
  }

  return { owner: "boundary_noop" };
}

function activeMarksAtSelection(doc: DocumentNode, sel: CanonicalSelection): MarkSet {
  if (sel.empty) {
    if (sel.storedMarks.length > 0) return sel.storedMarks;
    const $p = resolvePos(doc, sel.from);
    if ($p.nodeBefore && $p.nodeBefore.kind === "text") return $p.nodeBefore.marks;
    if ($p.nodeAfter && $p.nodeAfter.kind === "text") return $p.nodeAfter.marks;
    return [];
  }
  const $f = resolvePos(doc, sel.from);
  if ($f.nodeAfter && $f.nodeAfter.kind === "text") return $f.nodeAfter.marks;
  return [];
}

/** Resolves effective OOXML SectionProps governing `pos` (scan forward to next paragraph carrier, else root). */
export function resolveGoverningSectionProps(
  doc: DocumentNode,
  pos: number,
): { readonly props: SectionProps; readonly carrierPos: number } {
  let cursor = 0;
  for (const block of doc.children) {
    const size = nodeSize(block);
    const blockEnd = cursor + size;
    if (block.kind === "paragraph" && block.attrs.sectionProps && blockEnd > pos) {
      return { props: block.attrs.sectionProps, carrierPos: cursor };
    }
    cursor = blockEnd;
  }
  return { props: doc.attrs.sectionProps, carrierPos: -1 };
}

type ChainableSubCommand = (
  state: EngineStateSnapshot,
) => { steps: readonly Step[]; selectionAfter?: SelectionCandidate } | null;

/** ProseMirror-style Responsibility Chain combinator (`chainCommands`). */
export function chainCommands(...handlers: readonly ChainableSubCommand[]): ChainableSubCommand {
  return (state) => {
    for (const h of handlers) {
      const plan = h(state);
      if (plan !== null) return plan;
    }
    return null;
  };
}

/**
 * Domain 05 §2.3 R3: Pressing Enter at the very beginning of the first cell's first paragraph
 * in a leading table inserts an unnumbered empty paragraph BEFORE the table!
 */
const insertParagraphBeforeLeadingTable: ChainableSubCommand = (state) => {
  const { doc, selection } = state;
  if (selection.kind !== "text" || !selection.empty) return null;
  const $p = resolvePos(doc, selection.from);
  if ($p.parent.kind !== "paragraph" || $p.parentOffset !== 0) return null;

  // Check if inside first paragraph of first cell of first row of a leading table
  if ($p.depth >= 4) {
    const cellFrame = $p.path[$p.depth - 1]!;
    const rowFrame = $p.path[$p.depth - 2]!;
    const tableFrame = $p.path[$p.depth - 3]!;
    const hostFrame = $p.path[$p.depth - 4]!;
    if (
      cellFrame.node.kind === "table_cell" &&
      cellFrame.childIndex === 0 &&
      rowFrame.node.kind === "table_row" &&
      rowFrame.childIndex === 0 &&
      tableFrame.node.kind === "table" &&
      tableFrame.childIndex === 0 &&
      hostFrame.childIndex === 0
    ) {
      const tableOpenPos = tableFrame.contentStartPos - 1;
      const leadingPara = createParagraph([]);
      return {
        steps: [
          {
            kind: "replace",
            from: tableOpenPos,
            to: tableOpenPos,
            slice: new Slice([leadingPara], 0, 0),
          },
        ],
        selectionAfter: { kind: "text", anchor: tableOpenPos + 1, head: tableOpenPos + 1 },
      };
    }
  }
  return null;
};

/**
 * Standard Enter split (`preserve-left` physical law):
 * If selection is non-empty, deletes selection first and splits in a single atomic transaction!
 * Note: left paragraph retains original `id`; any OOXML `sectionProps` on the split paragraph
 * stays on the RIGHT paragraph (ending the section), while new paragraph inherits normal formatting.
 */
const splitParagraphStandard: ChainableSubCommand = (state) => {
  const { doc, selection } = state;
  if (selection.kind === "cell") return null;

  if (selection.kind === "text" && !selection.empty) {
    const mixed = inspectMixedTableSelection(doc, selection.anchor, selection.head);
    if (mixed) {
      // Domain 03 §2.3 Word Exception #3: backward mixed body-table Enter removes covered rows without extra split
      const plan = compileMixedTableRemovalSteps(mixed);
      return {
        steps: plan.steps,
        selectionAfter: {
          kind: "text",
          anchor: plan.landingCaretPos,
          head: plan.landingCaretPos,
          affinity: "forward",
        },
      };
    }
  }

  const from = selection.from;
  const to = selection.to;
  const $from = resolvePos(doc, from);
  const $to = resolvePos(doc, to);
  if ($from.parent.kind !== "paragraph" || $to.parent.kind !== "paragraph") return null;

  const startPara = $from.parent as ParagraphNode;
  const endPara = $to.parent as ParagraphNode;
  const {
    sectionProps: _dropLeftSec,
    isPageBreakOnly: _dropPb,
    ...leftCleanAttrs
  } = startPara.attrs;
  const rightAttrs = {
    ...leftCleanAttrs,
    ...(endPara.attrs.sectionProps ? { sectionProps: endPara.attrs.sectionProps } : {}),
  };

  const splitSlice = new Slice(
    [createParagraph([], leftCleanAttrs), createParagraph([], rightAttrs)],
    1,
    1,
  );

  // If startPara had sectionProps and we split inside it, clear leftPara's sectionProps so it moves to rightPara
  const steps: Step[] = [];
  if (startPara.attrs.sectionProps) {
    const startParaOpenPos = $from.path[$from.depth]!.contentStartPos - 1;
    steps.push({
      kind: "attr",
      pos: startParaOpenPos,
      attrs: leftCleanAttrs,
    });
  }
  steps.push({
    kind: "replace",
    from,
    to,
    slice: splitSlice,
  });

  const caretAfter = from + 2;
  return {
    steps,
    selectionAfter: { kind: "text", anchor: caretAfter, head: caretAfter, affinity: "forward" },
  };
};

const enterResponsibilityChain = chainCommands(
  insertParagraphBeforeLeadingTable,
  splitParagraphStandard,
);

function denialResponse(code: DenialCode, diagnostic?: string): CommandExecutionOutcome {
  return {
    status: "denied",
    denialCode: code,
    messageZh: commandsSpecJson.denialCodes[code].messageZh,
    ...(diagnostic !== undefined ? { diagnostic } : {}),
  };
}

function executeInlineNodeInsertion(
  state: EngineStateSnapshot,
  commandId: CommandId,
  historyCoalesce: boolean,
  inlineNode: ReturnType<typeof createText> | ReturnType<typeof createAtom>,
): CommandExecutionOutcome {
  const { doc, selection } = state;
  const insertedLen = nodeSize(inlineNode);
  const steps: Step[] = [];

  if (selection.kind === "cell") {
    const firstCell = selection.cellPositions[0]!;
    steps.push(...buildCellClearFourStepPlan(doc, state.annotations, firstCell));
    const insertPos = firstCell + 2;
    steps.push({
      kind: "replace",
      from: insertPos,
      to: insertPos,
      slice: new Slice([inlineNode], 0, 0),
    });
    const sealedCell = sealTransaction({
      before: state,
      commandId,
      historyCoalesce,
      draftSteps: steps,
      selectionAfter: {
        kind: "text",
        anchor: insertPos + insertedLen,
        head: insertPos + insertedLen,
        affinity: "forward",
      },
    });
    return sealedCell.ok
      ? {
          status: "executed",
          transaction: sealedCell.transaction,
          nextState: sealedCell.transaction.after,
        }
      : denialResponse(sealedCell.denialCode, sealedCell.diagnostic);
  }

  if (!selection.empty && selection.kind === "text") {
    const mixed = inspectMixedTableSelection(doc, selection.anchor, selection.head);
    if (mixed) {
      const plan = compileMixedTableRemovalSteps(mixed);
      steps.push(...plan.steps);
      steps.push({
        kind: "replace",
        from: plan.landingCaretPos,
        to: plan.landingCaretPos,
        slice: new Slice([inlineNode], 0, 0),
      });
      const caretAfterMixed = plan.landingCaretPos + insertedLen;
      const sealedMixed = sealTransaction({
        before: state,
        commandId,
        historyCoalesce,
        draftSteps: steps,
        selectionAfter: {
          kind: "text",
          anchor: caretAfterMixed,
          head: caretAfterMixed,
          affinity: "forward",
        },
      });
      return sealedMixed.ok
        ? {
            status: "executed",
            transaction: sealedMixed.transaction,
            nextState: sealedMixed.transaction.after,
          }
        : denialResponse(sealedMixed.denialCode, sealedMixed.diagnostic);
    }
  }

  const from: number = selection.from;
  const to: number = selection.to;
  const $from = resolvePos(doc, from);
  const $to = resolvePos(doc, to);
  const sameDepthParagraphs =
    $from.parent.kind === "paragraph" &&
    $to.parent.kind === "paragraph" &&
    $from.parent !== $to.parent;

  const slice = sameDepthParagraphs
    ? new Slice([createParagraph([inlineNode], ($from.parent as ParagraphNode).attrs)], 1, 1)
    : new Slice([inlineNode], 0, 0);

  steps.push({ kind: "replace", from, to, slice });
  const caretAfter = from + insertedLen;
  const sealed = sealTransaction({
    before: state,
    commandId,
    historyCoalesce,
    draftSteps: steps,
    selectionAfter: { kind: "text", anchor: caretAfter, head: caretAfter, affinity: "forward" },
  });
  return sealed.ok
    ? { status: "executed", transaction: sealed.transaction, nextState: sealed.transaction.after }
    : denialResponse(sealed.denialCode, sealed.diagnostic);
}

function executeMultiCellClear(
  state: EngineStateSnapshot,
  commandId: CommandId,
  cellPositions: readonly number[],
): CommandExecutionOutcome {
  const sortedDesc = [...cellPositions].sort((a, b) => b - a);
  const steps: Step[] = [];
  let simState = { doc: state.doc, annotations: state.annotations };
  for (const cp of sortedDesc) {
    const cellSteps = buildCellClearFourStepPlan(simState.doc, simState.annotations, cp);
    for (const cs of cellSteps) {
      simState = applyStep(simState, cs);
      steps.push(cs);
    }
  }
  const firstCell = cellPositions[0]!;
  const sealed = sealTransaction({
    before: state,
    commandId,
    historyCoalesce: false,
    draftSteps: steps,
    selectionAfter: { kind: "text", anchor: firstCell + 2, head: firstCell + 2 },
  });
  return sealed.ok
    ? { status: "executed", transaction: sealed.transaction, nextState: sealed.transaction.after }
    : denialResponse(sealed.denialCode, sealed.diagnostic);
}

interface LocatedParagraph {
  readonly openPos: number;
  readonly node: ParagraphNode;
}

function collectTouchedParagraphs(
  doc: DocumentNode,
  selection: CanonicalSelection,
): readonly LocatedParagraph[] {
  const out: LocatedParagraph[] = [];
  const selFrom = selection.from;
  const selTo = selection.to;
  const isEmpty = selection.empty;
  const cellSet: ReadonlySet<number> | null =
    selection.kind === "cell" ? new Set<number>(selection.cellPositions) : null;

  const walkBlocks = (blocks: readonly BlockNode[], startPos: number, inSelectedCell: boolean) => {
    let cursor = startPos;
    for (const block of blocks) {
      const size = nodeSize(block);
      const end = cursor + size;
      if (block.kind === "paragraph") {
        const touched = inSelectedCell
          ? true
          : isEmpty
            ? selFrom >= cursor && selFrom <= end
            : end > selFrom && cursor < selTo;
        if (touched) {
          out.push({ openPos: cursor, node: block });
        }
      } else {
        let rowCursor = cursor + 1;
        for (const row of block.children) {
          let cellCursor = rowCursor + 1;
          for (const cell of row.children) {
            const cellSize = nodeSize(cell);
            const cellEnd = cellCursor + cellSize;
            const cellSelected = inSelectedCell || (cellSet?.has(cellCursor) ?? false);
            if (cellSelected || (cellEnd >= selFrom && cellCursor <= selTo)) {
              walkBlocks(cell.children, cellCursor + 1, cellSelected);
            }
            cellCursor = cellEnd;
          }
          rowCursor += nodeSize(row);
        }
      }
      cursor = end;
    }
  };

  walkBlocks(doc.children, 0, false);
  return out;
}

function executeToggleMark(
  state: EngineStateSnapshot,
  commandId: CommandId,
  markType: MarkType,
): CommandExecutionOutcome {
  const { doc, selection } = state;
  const active = activeMarksAtSelection(doc, selection);
  const hasMark = active.includes(markType);

  if (selection.empty) {
    // Law G1: toggle pending storedMarks on selection without mutating document tree!
    const nextMarks = hasMark
      ? active.filter((m) => m !== markType)
      : canonicalizeMarks([...active, markType]);
    const nextSelection = commitSelectionWrite(
      doc,
      {
        kind: "text",
        anchor: selection.anchor,
        head: selection.head,
        affinity: selection.affinity,
        storedMarks: nextMarks,
      },
      "local_command",
    );
    return {
      status: "selection_only",
      nextState: { ...state, selection: nextSelection },
    };
  }

  const sealed = sealTransaction({
    before: state,
    commandId,
    historyCoalesce: false,
    draftSteps: [
      {
        kind: "mark",
        op: hasMark ? "remove" : "add",
        from: selection.from,
        to: selection.to,
        mark: markType,
      },
    ],
  });
  return sealed.ok
    ? { status: "executed", transaction: sealed.transaction, nextState: sealed.transaction.after }
    : denialResponse(sealed.denialCode, sealed.diagnostic);
}

function executeParagraphAttrCommand(
  state: EngineStateSnapshot,
  commandId: CommandId,
  computeNextAttrs: (
    para: ParagraphNode,
    touched: readonly LocatedParagraph[],
    index: number,
  ) => ParagraphAttrs | null,
): CommandExecutionOutcome {
  const touched = collectTouchedParagraphs(state.doc, state.selection);
  if (touched.length === 0) return { status: "noop", nextState: state };

  const steps: Step[] = [];
  for (let i = 0; i < touched.length; i += 1) {
    const target = touched[i]!;
    const nextAttrs = computeNextAttrs(target.node, touched, i);
    if (nextAttrs !== null) {
      steps.push({
        kind: "attr",
        pos: target.openPos,
        attrs: nextAttrs,
      });
    }
  }
  if (steps.length === 0) return { status: "noop", nextState: state };

  const sealed = sealTransaction({
    before: state,
    commandId,
    historyCoalesce: false,
    draftSteps: steps,
  });
  return sealed.ok
    ? { status: "executed", transaction: sealed.transaction, nextState: sealed.transaction.after }
    : denialResponse(sealed.denialCode, sealed.diagnostic);
}

function executeInlineAtomInsertion(
  state: EngineStateSnapshot,
  commandId: CommandId,
  atomKind: InlineAtomKind,
): CommandExecutionOutcome {
  return executeInlineNodeInsertion(state, commandId, false, createAtom(atomKind));
}

function resolveActiveParagraph(
  doc: DocumentNode,
  selection: CanonicalSelection,
): ParagraphNode | null {
  const $pos = resolvePos(doc, selection.from);
  if ($pos.parent.kind === "paragraph") return $pos.parent;
  const touched = collectTouchedParagraphs(doc, selection);
  return touched[0]?.node ?? null;
}

/**
 * Evaluates the read-only `CommandStateSnapshot` for L9 UI toolbars (`evaluate ⇔ execute` single source).
 */
export function evaluateCommandStates(state: EngineStateSnapshot): CommandStateSnapshot {
  const activeMarks = activeMarksAtSelection(state.doc, state.selection);
  const govSection = resolveGoverningSectionProps(state.doc, state.selection.from);
  const activePara = resolveActiveParagraph(state.doc, state.selection);
  const inTableRow = findAncestorOfKind(state.doc, state.selection.from, "table_row") !== null;
  const inTableCell =
    findAncestorOfKind(state.doc, state.selection.from, "table_cell") !== null ||
    findAncestorOfKind(state.doc, state.selection.to, "table_cell") !== null;
  const commandIds = Object.keys(commandsSpecJson.commands) as CommandId[];
  const items = {} as Record<CommandId, CommandEvaluationItem>;

  for (const id of commandIds) {
    const spec = commandsSpecJson.commands[id];
    const admission = evaluateCommandAdmission(state, id);
    let enabled = admission.allowed;
    let denialCode: DenialCode | null = admission.allowed ? null : admission.denialCode;

    if (enabled && id === "insert_table_row" && !inTableRow) {
      enabled = false;
      denialCode = "NO_TABLE_IN_CONTEXT";
    } else if (enabled && id === "insert_table" && inTableCell) {
      enabled = false;
      denialCode = "NESTED_TABLE_UNSUPPORTED";
    }

    const active =
      id === "toggle_bold"
        ? activeMarks.includes("bold")
        : id === "toggle_italic"
          ? activeMarks.includes("italic")
          : id === "toggle_underline"
            ? activeMarks.includes("underline")
            : id === "set_heading_level"
              ? (activePara?.attrs.outlineLevel ?? 0) > 0
              : id === "toggle_list"
                ? (activePara?.attrs.listNumId ?? 0) > 0
                : id === "set_section_orientation"
                  ? govSection.props.orientation === "landscape"
                  : false;
    items[id] = {
      id,
      label: spec.label,
      enabled,
      active,
      denialCode,
    };
  }

  const sel = state.selection;
  const selectionSummary =
    sel.kind === "cell"
      ? `CellSelection(${sel.cellPositions.length} cells)`
      : sel.kind === "node"
        ? `NodeSelection(${sel.nodeKind} @ ${sel.from})`
        : sel.empty
          ? `Caret(pos=${sel.from}, marks=[${activeMarks.join(",")}])`
          : `Range(${sel.from}..${sel.to})`;

  return {
    revision: state.revision,
    activeSectionOrientation: govSection.props.orientation,
    selectionSummary,
    items,
  };
}

/**
 * Executes a registered L3 command:
 * 1. Runs identical L4 `evaluateCommandAdmission` gate;
 * 2. Compiles semantic intent into L5 draft `Step[]`;
 * 3. Seals through L4 `sealTransaction` (3-stage bounded post-fixer + schema invariant verification).
 */
export function executeCommand(
  state: EngineStateSnapshot,
  commandId: CommandId,
  params?: CommandParams,
): CommandExecutionOutcome {
  const admission = evaluateCommandAdmission(state, commandId);
  if (!admission.allowed) {
    return denialResponse(admission.denialCode);
  }

  const cmdMeta = commandsSpecJson.commands[commandId];
  const { doc, selection } = state;

  if (commandId === "insert_text") {
    const text = params && "text" in params ? params.text : "";
    if (text.length === 0) return { status: "noop", nextState: state };
    const marks = activeMarksAtSelection(doc, selection);
    const textNode = createText(text, marks);
    return executeInlineNodeInsertion(state, commandId, cmdMeta.historyCoalesce, textNode);
  }

  if (commandId === "enter_key") {
    const plan = enterResponsibilityChain(state);
    if (!plan) return { status: "noop", nextState: state };
    const sealed = sealTransaction({
      before: state,
      commandId,
      historyCoalesce: cmdMeta.historyCoalesce,
      draftSteps: plan.steps,
      ...(plan.selectionAfter !== undefined ? { selectionAfter: plan.selectionAfter } : {}),
    });
    return sealed.ok
      ? { status: "executed", transaction: sealed.transaction, nextState: sealed.transaction.after }
      : denialResponse(sealed.denialCode, sealed.diagnostic);
  }

  if (commandId === "delete_backward" || commandId === "delete_forward") {
    const dir = commandId === "delete_backward" ? "backward" : "forward";
    const route = routeSelectionRemoval(state, dir);

    if (route.owner === "boundary_noop") {
      return { status: "noop", nextState: state };
    }

    if (route.owner === "two_step_field_select") {
      // Step 1 of two-step dynamic field removal: select the whole atomic field `[pos, pos+1]`
      const nextSelection = commitSelectionWrite(
        doc,
        { kind: "text", anchor: route.fieldPos, head: route.fieldPos + 1 },
        "local_command",
      );
      return {
        status: "selection_only",
        nextState: { ...state, selection: nextSelection },
      };
    }

    if (route.owner === "table_cells_clear") {
      return executeMultiCellClear(state, commandId, route.cellPositions);
    }

    if (route.owner === "mixed_table_rows_remove") {
      const plan = compileMixedTableRemovalSteps(route.mixed);
      const sealed = sealTransaction({
        before: state,
        commandId,
        historyCoalesce: false,
        draftSteps: plan.steps,
        selectionAfter: {
          kind: "text",
          anchor: plan.landingCaretPos,
          head: plan.landingCaretPos,
        },
      });
      return sealed.ok
        ? {
            status: "executed",
            transaction: sealed.transaction,
            nextState: sealed.transaction.after,
          }
        : denialResponse(sealed.denialCode, sealed.diagnostic);
    }

    // `range_remove` or `adjacent_unit_remove`
    const { from, to } = route;
    const $f = resolvePos(doc, from);
    const $t = resolvePos(doc, to);

    // Word paragraph-join attribute rule (Domain 02 §4.1):
    // If start is at paragraph offset 0 (whole first paragraph consumed), adopt surviving second paragraph's attrs;
    // otherwise keep starting paragraph's attrs (`preserve-left`).
    const isCrossParagraphJoin =
      $f.parent.kind === "paragraph" &&
      $t.parent.kind === "paragraph" &&
      $f.parent !== $t.parent &&
      $f.depth === $t.depth;

    let step: Step;
    if (isCrossParagraphJoin) {
      const startAtZero = $f.parentOffset === 0;
      const startPara = $f.parent as ParagraphNode;
      const endPara = $t.parent as ParagraphNode;
      const mergedSectionProps = endPara.attrs.sectionProps ?? startPara.attrs.sectionProps;
      const targetAttrs = startAtZero
        ? endPara.attrs
        : {
            ...startPara.attrs,
            ...(mergedSectionProps !== undefined
              ? { sectionProps: mergedSectionProps }
              : { sectionProps: undefined }),
          };
      const cleanedAttrs = Object.fromEntries(
        Object.entries(targetAttrs).filter(([, v]) => v !== undefined),
      );
      step = {
        kind: "replace",
        from,
        to,
        slice: new Slice([createParagraph([], cleanedAttrs)], 1, 1),
        preferSliceAttrsOnJoin: true,
      };
    } else {
      step = {
        kind: "replace",
        from,
        to,
        slice: Slice.EMPTY,
      };
    }

    const sealed = sealTransaction({
      before: state,
      commandId,
      historyCoalesce: false,
      draftSteps: [step],
    });
    return sealed.ok
      ? { status: "executed", transaction: sealed.transaction, nextState: sealed.transaction.after }
      : denialResponse(sealed.denialCode, sealed.diagnostic);
  }

  if (commandId === "toggle_bold") {
    return executeToggleMark(state, commandId, "bold");
  }

  if (commandId === "toggle_italic") {
    return executeToggleMark(state, commandId, "italic");
  }

  if (commandId === "toggle_underline") {
    return executeToggleMark(state, commandId, "underline");
  }

  if (commandId === "insert_hard_break") {
    return executeInlineAtomInsertion(state, commandId, "hard_break");
  }

  if (commandId === "set_paragraph_align") {
    const align = params && "align" in params ? params.align : "left";
    return executeParagraphAttrCommand(state, commandId, (para) => {
      if ((para.attrs.align ?? "left") === align && para.attrs.align === align) return null;
      return { ...para.attrs, align };
    });
  }

  if (commandId === "set_heading_level") {
    const level = params && "level" in params ? params.level : 0;
    return executeParagraphAttrCommand(state, commandId, (para) => {
      if (level === 0) {
        if (para.attrs.outlineLevel === undefined) return null;
        const { outlineLevel: _drop, ...rest } = para.attrs;
        return rest;
      }
      if (para.attrs.outlineLevel === level) return null;
      return { ...para.attrs, outlineLevel: level };
    });
  }

  if (commandId === "toggle_list") {
    const targetListId =
      params && "listNumId" in params && params.listNumId !== undefined ? params.listNumId : 1;
    return executeParagraphAttrCommand(state, commandId, (para, touched) => {
      const allMatch = touched.every((t) => t.node.attrs.listNumId === targetListId);
      if (allMatch) {
        const { listNumId: _drop, ...rest } = para.attrs;
        return rest;
      }
      return { ...para.attrs, listNumId: targetListId };
    });
  }

  if (commandId === "insert_table") {
    if (
      findAncestorOfKind(doc, selection.from, "table_cell") ||
      findAncestorOfKind(doc, selection.to, "table_cell")
    ) {
      return denialResponse("NESTED_TABLE_UNSUPPORTED");
    }
    const rawRows = params && "rows" in params && params.rows !== undefined ? params.rows : 3;
    const rawCols = params && "cols" in params && params.cols !== undefined ? params.cols : 3;
    const rows = Math.max(1, Math.min(12, Math.floor(rawRows)));
    const cols = Math.max(1, Math.min(8, Math.floor(rawCols)));

    const tableRows = Array.from({ length: rows }, () =>
      createTableRow(Array.from({ length: cols }, () => createTableCell([createParagraph([])]))),
    );
    const tableNode = createTable(tableRows);

    const $from = resolvePos(doc, selection.from);
    const rootFrame = $from.path[0]!;
    let insertPos = 0;
    const targetBlockIdx = Math.min(rootFrame.childIndex, Math.max(0, doc.children.length - 1));
    for (let i = 0; i <= targetBlockIdx && i < doc.children.length; i += 1) {
      insertPos += nodeSize(doc.children[i]!);
    }

    const caretInFirstCell = insertPos + 4;
    const sealed = sealTransaction({
      before: state,
      commandId,
      historyCoalesce: false,
      draftSteps: [
        {
          kind: "replace",
          from: insertPos,
          to: insertPos,
          slice: new Slice([tableNode], 0, 0),
        },
      ],
      selectionAfter: {
        kind: "text",
        anchor: caretInFirstCell,
        head: caretInFirstCell,
        affinity: "forward",
      },
    });
    return sealed.ok
      ? { status: "executed", transaction: sealed.transaction, nextState: sealed.transaction.after }
      : denialResponse(sealed.denialCode, sealed.diagnostic);
  }

  if (commandId === "insert_table_row") {
    const rowAncestor = findAncestorOfKind(doc, selection.from, "table_row");
    if (!rowAncestor) return denialResponse("NO_TABLE_IN_CONTEXT");
    const rowNode = rowAncestor.node as TableRowNode;
    const colBudget = Math.max(
      1,
      rowNode.children.reduce((acc, c) => acc + Math.max(1, Math.floor(c.attrs.colSpan ?? 1)), 0),
    );
    const newRow = createTableRow(
      Array.from({ length: colBudget }, () => createTableCell([createParagraph([])])),
    );
    const position = params && "position" in params && params.position ? params.position : "below";
    const insertPos =
      position === "above" ? rowAncestor.openPos : rowAncestor.openPos + nodeSize(rowNode);
    const caretInNewRow = insertPos + 3;
    const sealed = sealTransaction({
      before: state,
      commandId,
      historyCoalesce: false,
      draftSteps: [
        {
          kind: "replace",
          from: insertPos,
          to: insertPos,
          slice: new Slice([newRow], 0, 0),
        },
      ],
      selectionAfter: {
        kind: "text",
        anchor: caretInNewRow,
        head: caretInNewRow,
        affinity: "forward",
      },
    });
    return sealed.ok
      ? { status: "executed", transaction: sealed.transaction, nextState: sealed.transaction.after }
      : denialResponse(sealed.denialCode, sealed.diagnostic);
  }

  if (commandId === "insert_num_pages") {
    return executeInlineAtomInsertion(state, commandId, "num_pages");
  }

  if (commandId === "insert_floating_box") {
    const width =
      params && "width" in params && params.width !== undefined ? Math.max(16, params.width) : 140;
    const height =
      params && "height" in params && params.height !== undefined
        ? Math.max(16, params.height)
        : 84;
    const offsetY =
      params && "offsetY" in params && params.offsetY !== undefined ? params.offsetY : 0;
    const id = params && "id" in params && params.id ? params.id : allocateNodeId("float");
    const spec: FloatingObstacleSpec = { id, width, height, offsetY };
    return executeParagraphAttrCommand(state, commandId, (para, _touched, idx) => {
      if (idx > 0) return null;
      return {
        ...para.attrs,
        floatingObstacles: [...(para.attrs.floatingObstacles ?? []), spec],
      };
    });
  }

  if (commandId === "add_annotation") {
    const annotationKind: AnnotationKind =
      params && "annotationKind" in params ? params.annotationKind : "bookmark";
    if (annotationKind === "comment" && selection.empty) {
      return denialResponse("ANNOTATION_RANGE_INVALID");
    }
    const id =
      params && "id" in params && params.id
        ? params.id
        : allocateNodeId(annotationKind === "comment" ? "cmt" : "bm");
    const text = params && "text" in params ? params.text : undefined;
    const entry: AnnotationEntry = {
      id,
      kind: annotationKind,
      start: selection.from,
      end: selection.to,
      startAssoc: annotationKind === "bookmark" ? -1 : 1,
      endAssoc: 1,
      ...(text !== undefined ? { text } : {}),
    };
    const steps: Step[] = [];
    if (annotationKind === "comment") {
      // Find the nearest valid inline paragraph position <= selection.to (safe for CellSelection!).
      let refPos: number = selection.to;
      while (refPos > selection.from) {
        if (resolvePos(doc, refPos).parent.kind === "paragraph") break;
        refPos -= 1;
      }
      if (resolvePos(doc, refPos).parent.kind !== "paragraph") {
        let forwardPos: number = selection.from;
        const maxPos = contentSize(doc);
        while (forwardPos <= maxPos) {
          if (resolvePos(doc, forwardPos).parent.kind === "paragraph") {
            refPos = forwardPos;
            break;
          }
          forwardPos += 1;
        }
      }
      const refAtom = createAtom("comment_ref", { commentId: id });
      steps.push({
        kind: "replace",
        from: refPos,
        to: refPos,
        slice: new Slice([refAtom], 0, 0),
      });
    }
    steps.push({ kind: "annotation", action: "upsert", entry });
    const sealed = sealTransaction({
      before: state,
      commandId,
      historyCoalesce: false,
      draftSteps: steps,
    });
    return sealed.ok
      ? { status: "executed", transaction: sealed.transaction, nextState: sealed.transaction.after }
      : denialResponse(sealed.denialCode, sealed.diagnostic);
  }

  if (commandId === "remove_annotation") {
    const id = params && "id" in params ? params.id : undefined;
    if (!id) return { status: "noop", nextState: state };
    const existing = state.annotations.find((a) => a.id === id);
    if (!existing) return { status: "noop", nextState: state };
    const steps: Step[] = [{ kind: "annotation", action: "remove", entry: existing }];
    if (existing.kind === "comment") {
      const refPos = collectCommentRefPositions(doc).get(existing.id);
      if (refPos !== undefined) {
        steps.push({
          kind: "replace",
          from: refPos,
          to: refPos + 1,
          slice: Slice.EMPTY,
        });
      }
    }
    const sealed = sealTransaction({
      before: state,
      commandId,
      historyCoalesce: false,
      draftSteps: steps,
    });
    return sealed.ok
      ? { status: "executed", transaction: sealed.transaction, nextState: sealed.transaction.after }
      : denialResponse(sealed.denialCode, sealed.diagnostic);
  }

  if (commandId === "insert_section_break") {
    // Domain 05 §2.2: Sole section-break insertion outlet = `paragraph-split` (`preserve-left`)!
    const secType: SectionBreakType =
      params && "sectionType" in params && params.sectionType ? params.sectionType : "nextPage";
    const from = selection.from;
    const to = selection.to;
    const $from = resolvePos(doc, from);
    if ($from.parent.kind !== "paragraph") return { status: "noop", nextState: state };

    const gov = resolveGoverningSectionProps(doc, from);
    const upperSectionProps: SectionProps = {
      ...gov.props,
      sectionType: secType,
    };

    const startPara = $from.parent as ParagraphNode;
    const leftAttrsWithSection = {
      ...startPara.attrs,
      sectionProps: upperSectionProps,
    };
    const { sectionProps: _drop, ...cleanRightAttrs } = startPara.attrs;

    const startParaOpenPos = $from.path[$from.depth]!.contentStartPos - 1;
    const steps: Step[] = [
      {
        kind: "attr",
        pos: startParaOpenPos,
        attrs: leftAttrsWithSection,
      },
      {
        kind: "replace",
        from,
        to,
        slice: new Slice(
          [createParagraph([], leftAttrsWithSection), createParagraph([], cleanRightAttrs)],
          1,
          1,
        ),
      },
    ];
    const caretInNewSection = from + 2;
    const sealed = sealTransaction({
      before: state,
      commandId,
      historyCoalesce: false,
      draftSteps: steps,
      selectionAfter: { kind: "text", anchor: caretInNewSection, head: caretInNewSection },
    });
    return sealed.ok
      ? { status: "executed", transaction: sealed.transaction, nextState: sealed.transaction.after }
      : denialResponse(sealed.denialCode, sealed.diagnostic);
  }

  if (commandId === "set_section_orientation") {
    const gov = resolveGoverningSectionProps(doc, selection.from);
    const nextOrientation = gov.props.orientation === "portrait" ? "landscape" : "portrait";
    // Domain 09 §2.1 Rule 16: swap pageWidth <-> pageHeight on orientation toggle
    const nextSectionProps: SectionProps = {
      ...gov.props,
      orientation: nextOrientation,
      pageWidth: gov.props.pageHeight,
      pageHeight: gov.props.pageWidth,
    };

    const step: Step =
      gov.carrierPos === -1
        ? {
            kind: "attr",
            pos: -1,
            attrs: { ...doc.attrs, sectionProps: nextSectionProps },
          }
        : {
            kind: "attr",
            pos: gov.carrierPos,
            attrs: {
              ...(resolvePos(doc, gov.carrierPos).nodeAfter as ParagraphNode).attrs,
              sectionProps: nextSectionProps,
            },
          };

    const sealed = sealTransaction({
      before: state,
      commandId,
      historyCoalesce: false,
      draftSteps: [step],
    });
    return sealed.ok
      ? { status: "executed", transaction: sealed.transaction, nextState: sealed.transaction.after }
      : denialResponse(sealed.denialCode, sealed.diagnostic);
  }

  if (commandId === "insert_page_number") {
    return executeInlineAtomInsertion(state, commandId, "page_number");
  }

  if (commandId === "delete_table_row") {
    const rowAncestor = findAncestorOfKind(doc, selection.from, "table_row");
    if (!rowAncestor) return denialResponse("NO_TABLE_IN_CONTEXT");
    const rowSize = nodeSize(rowAncestor.node);
    const sealed = sealTransaction({
      before: state,
      commandId,
      historyCoalesce: false,
      draftSteps: [
        {
          kind: "replace",
          from: rowAncestor.openPos,
          to: rowAncestor.openPos + rowSize,
          slice: Slice.EMPTY,
        },
      ],
    });
    return sealed.ok
      ? { status: "executed", transaction: sealed.transaction, nextState: sealed.transaction.after }
      : denialResponse(sealed.denialCode, sealed.diagnostic);
  }

  if (commandId === "clear_table_cells") {
    const cellPositions =
      selection.kind === "cell"
        ? selection.cellPositions
        : (() => {
            const c = findAncestorOfKind(doc, selection.from, "table_cell");
            return c ? [c.openPos] : [];
          })();
    if (cellPositions.length === 0) return denialResponse("NO_TABLE_IN_CONTEXT");
    return executeMultiCellClear(state, commandId, cellPositions);
  }

  return { status: "noop", nextState: state };
}

const MARK_TOGGLE_COMMAND: Readonly<Record<MarkType, CommandId>> = {
  bold: "toggle_bold",
  italic: "toggle_italic",
  underline: "toggle_underline",
};

/**
 * Computes the minimal toggle-mark commands required to make the range `[from, to)` match
 * `targetMarks` without hardcoding `MarkType` lists outside L0/L3.
 */
export function planFormatPainterMarkCommands(
  doc: DocumentNode,
  from: number,
  to: number,
  targetMarks: MarkSet,
): readonly CommandId[] {
  if (from === to) return [];
  const currentMarks = extractMarksAtPos(doc, Math.min(from, to));
  const commands: CommandId[] = [];
  for (const mark of MARK_ORDER) {
    if (targetMarks.includes(mark) !== currentMarks.includes(mark)) {
      commands.push(MARK_TOGGLE_COMMAND[mark]);
    }
  }
  return commands;
}

/**
 * Applies `targetMarks` onto the active non-empty selection by executing each required mark
 * toggle command through L3/L4 admission and sealing.
 */
export function applyFormatPainterMarks(
  state: EngineStateSnapshot,
  targetMarks: MarkSet,
): {
  readonly nextState: EngineStateSnapshot;
  readonly outcomes: readonly CommandExecutionOutcome[];
} {
  if (state.doc.attrs.readOnly || state.selection.anchor === state.selection.head) {
    return { nextState: state, outcomes: [] };
  }
  const cmds = planFormatPainterMarkCommands(
    state.doc,
    state.selection.anchor,
    state.selection.head,
    targetMarks,
  );
  let working = state;
  const outcomes: CommandExecutionOutcome[] = [];
  for (const cmd of cmds) {
    const outcome = executeCommand(working, cmd);
    outcomes.push(outcome);
    if (outcome.status === "executed" || outcome.status === "selection_only") {
      working = outcome.nextState;
    }
  }
  return { nextState: working, outcomes };
}
