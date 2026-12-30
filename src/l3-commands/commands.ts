import commandsSpecJson from "../../spec/commands-and-denials.json" with { type: "json" };
import {
  type AnnotationEntry,
  type AnnotationKind,
  addMark,
  allocateNodeId,
  type BlockNode,
  canonicalizeMarks,
  collectCommentRefPositions,
  contentSize,
  createAtom,
  createParagraph,
  createSectionBreak,
  createTable,
  createTableCell,
  createTableRow,
  createText,
  type DocumentNode,
  extractMarksAtPos,
  type FloatingObstacleSpec,
  findMarkByType,
  getMarkAttrs,
  getMarkType,
  hasMarkType,
  type InlineAtomKind,
  isSimpleMarkType,
  isTwoStepDeleteKind,
  isValidMark,
  MARK_ORDER,
  type Mark,
  type MarkSet,
  type MarkType,
  nodeSize,
  normalizeMark,
  type ParagraphAttrs,
  type ParagraphNode,
  removeMark,
  resolvePos,
  type SectionBreakType,
  type SectionProps,
  type SimpleMarkType,
  sameMark,
  serializeMarkSetKey,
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
  | { readonly mark: Mark; readonly op?: "add" | "remove" }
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
        if (prevBlock.kind === "section_break") {
          const beforeBreak =
            blockIdx >= 2 ? containerFrame.node.children[blockIdx - 2] : undefined;
          if (beforeBreak && beforeBreak.kind === "paragraph") {
            // Delete `</p><section_break><p>` (3 tokens) and join adjacent paragraphs
            return { owner: "adjacent_unit_remove", from: pos - 3, to: pos };
          }
          // Delete standalone section_break token (`[pos - 2, pos - 1]`)
          return { owner: "adjacent_unit_remove", from: pos - 2, to: pos - 1 };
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
        return { owner: "adjacent_unit_remove", from: pos, to: pos + 2 };
      }
      if (nextBlock.kind === "section_break") {
        const afterBreak = containerFrame.node.children[blockIdx + 2];
        if (afterBreak && afterBreak.kind === "paragraph") {
          // Delete `</p><section_break><p>` (3 tokens) and join adjacent paragraphs
          return { owner: "adjacent_unit_remove", from: pos, to: pos + 3 };
        }
        // Delete standalone section_break token (`[pos + 1, pos + 2]`)
        return { owner: "adjacent_unit_remove", from: pos + 1, to: pos + 2 };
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
    if (sel.storedMarks.length > 0 || (sel.kind === "text" && sel.storedMarksExplicit)) {
      return sel.storedMarks;
    }
    const $p = resolvePos(doc, sel.from);
    if ($p.nodeBefore && $p.nodeBefore.kind === "text") return $p.nodeBefore.marks;
    if ($p.nodeAfter && $p.nodeAfter.kind === "text") return $p.nodeAfter.marks;
    return [];
  }
  const $f = resolvePos(doc, sel.from);
  if ($f.nodeAfter && $f.nodeAfter.kind === "text") return $f.nodeAfter.marks;
  return [];
}

/**
 * Resolves the effective SectionProps governing `pos` under the native forward-sectioning model:
 * `doc.attrs.sectionProps` always governs Section 0 (`ownerPos === -1`), and each `section_break`
 * opening at or before `pos` starts a new section carrying its own `attrs.sectionProps`.
 */
export function resolveGoverningSectionProps(
  doc: DocumentNode,
  pos: number,
): { readonly props: SectionProps; readonly ownerPos: number; readonly sectionIndex: number } {
  let props = doc.attrs.sectionProps;
  let ownerPos = -1;
  let sectionIndex = 0;
  let cursor = 0;
  for (const block of doc.children) {
    const size = nodeSize(block);
    if (block.kind === "section_break") {
      if (cursor <= pos) {
        props = block.attrs.sectionProps;
        ownerPos = cursor;
        sectionIndex += 1;
      } else {
        break;
      }
    }
    cursor += size;
  }
  return { props, ownerPos, sectionIndex };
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
 * If selection is non-empty, deletes selection first and splits in a single atomic transaction.
 * Left paragraph retains its original `id`, while the new right paragraph inherits clean formatting.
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
  const { isPageBreakOnly: _dropPb, ...leftCleanAttrs } = startPara.attrs;

  const splitSlice = new Slice(
    [createParagraph([], leftCleanAttrs), createParagraph([], leftCleanAttrs)],
    1,
    1,
  );

  const caretAfter = from + 2;
  return {
    steps: [
      {
        kind: "replace",
        from,
        to,
        slice: splitSlice,
      },
    ],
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
      } else if (block.kind === "table") {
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
  const hasMark = hasMarkType(active, markType);

  if (selection.empty) {
    // Law G1: toggle pending storedMarks on selection without mutating document tree!
    const nextMarks = hasMark ? removeMark(active, markType) : addMark(active, markType);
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

function executeSetMark(
  state: EngineStateSnapshot,
  commandId: CommandId,
  mark: Mark,
  op: "add" | "remove" = "add",
): CommandExecutionOutcome {
  if (!isValidMark(mark) || (op !== "add" && op !== "remove")) {
    return denialResponse("INVALID_MARK_PAYLOAD");
  }
  const { doc, selection } = state;
  const normalized = normalizeMark(mark);
  if (
    op === "add" &&
    !isSimpleMarkType(getMarkType(normalized)) &&
    typeof normalized === "string"
  ) {
    return denialResponse("INVALID_MARK_PAYLOAD");
  }
  if (selection.empty) {
    const active = activeMarksAtSelection(doc, selection);
    const nextMarks = op === "add" ? addMark(active, normalized) : removeMark(active, normalized);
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
        op,
        from: selection.from,
        to: selection.to,
        mark: normalized,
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
  const activeColorMark = findMarkByType(activeMarks, "text_color");
  const activeColorAttr = activeColorMark ? getMarkAttrs(activeColorMark)?.color : undefined;
  const activeTextColor =
    typeof activeColorAttr === "string" && activeColorAttr.length > 0 ? activeColorAttr : null;
  const govSection = resolveGoverningSectionProps(state.doc, state.selection.from);
  const activePara = resolveActiveParagraph(state.doc, state.selection);
  const inTableRow = findAncestorOfKind(state.doc, state.selection.from, "table_row") !== null;
  const inTableCell =
    state.selection.kind === "cell" ||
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
    } else if (enabled && id === "insert_section_break" && inTableCell) {
      enabled = false;
      denialCode = "SECTION_BREAK_INSIDE_TABLE_FORBIDDEN";
    }

    const active =
      id === "toggle_bold"
        ? hasMarkType(activeMarks, "bold")
        : id === "toggle_italic"
          ? hasMarkType(activeMarks, "italic")
          : id === "toggle_underline"
            ? hasMarkType(activeMarks, "underline")
            : id === "set_mark"
              ? activeMarks.some((m) => !isSimpleMarkType(getMarkType(m)))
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
          ? `Caret(pos=${sel.from}, marks=[${serializeMarkSetKey(activeMarks)}])`
          : `Range(${sel.from}..${sel.to})`;

  return {
    revision: state.revision,
    activeSectionOrientation: govSection.props.orientation,
    activeTextColor,
    activeHeadingLevel: activePara?.attrs.outlineLevel ?? 0,
    activeParagraphAlign: activePara?.attrs.align ?? "left",
    activeListNumId: activePara?.attrs.listNumId ?? null,
    selectionEmpty: sel.empty,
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
      const targetAttrs = startAtZero ? endPara.attrs : startPara.attrs;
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

  if (commandId === "set_mark") {
    if (!params || !("mark" in params)) {
      return { status: "noop", nextState: state };
    }
    return executeSetMark(state, commandId, params.mark, params.op ?? "add");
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
      selection.kind === "cell" ||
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
    if (
      selection.kind === "cell" ||
      findAncestorOfKind(doc, selection.from, "table_cell") ||
      findAncestorOfKind(doc, selection.to, "table_cell")
    ) {
      return denialResponse("SECTION_BREAK_INSIDE_TABLE_FORBIDDEN");
    }
    // Native forward-sectioning model: split the current paragraph (`preserve-left`) and insert an
    // explicit `section_break` block node carrying the new section's `attrs.sectionProps`.
    const secType: SectionBreakType =
      params && "sectionType" in params && params.sectionType ? params.sectionType : "nextPage";
    const from = selection.from;
    const to = selection.to;
    const $from = resolvePos(doc, from);
    const $to = resolvePos(doc, to);
    if ($from.parent.kind !== "paragraph" || $to.parent.kind !== "paragraph") {
      return { status: "noop", nextState: state };
    }

    const gov = resolveGoverningSectionProps(doc, from);
    const nextSectionProps: SectionProps = {
      ...gov.props,
      sectionType: secType,
    };

    const startPara = $from.parent as ParagraphNode;
    const { isPageBreakOnly: _dropPb, ...cleanAttrs } = startPara.attrs;
    const sectionBreakNode = createSectionBreak(nextSectionProps);

    const steps: Step[] = [
      {
        kind: "replace",
        from,
        to,
        slice: new Slice(
          [createParagraph([], cleanAttrs), sectionBreakNode, createParagraph([], cleanAttrs)],
          1,
          1,
        ),
      },
    ];
    const caretInNewSection = from + 3;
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
    // Swap pageWidth <-> pageHeight on orientation toggle
    const nextSectionProps: SectionProps = {
      ...gov.props,
      orientation: nextOrientation,
      pageWidth: gov.props.pageHeight,
      pageHeight: gov.props.pageWidth,
    };

    const step: Step =
      gov.ownerPos === -1
        ? {
            kind: "attr",
            pos: -1,
            attrs: { ...doc.attrs, sectionProps: nextSectionProps },
          }
        : {
            kind: "attr",
            pos: gov.ownerPos,
            attrs: { sectionProps: nextSectionProps },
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

const SIMPLE_MARK_TOGGLE_COMMAND: Readonly<Partial<Record<SimpleMarkType, CommandId>>> = {
  bold: "toggle_bold",
  italic: "toggle_italic",
  underline: "toggle_underline",
};

export interface PlannedFormatPainterCommand {
  readonly commandId: CommandId;
  readonly params?: CommandParams;
  readonly markOp: {
    readonly op: "add" | "remove";
    readonly mark: Mark;
  };
}

function collectMarkSetsInRange(doc: DocumentNode, from: number, to: number): MarkSet[] {
  const sets: MarkSet[] = [];
  const walkBlocks = (blocks: readonly BlockNode[], contentStart: number): void => {
    let cursor = 0;
    for (const block of blocks) {
      const size = nodeSize(block);
      const s = contentStart + cursor;
      const e = s + size;
      cursor += size;
      if (e <= from || s >= to) continue;
      if (block.kind === "paragraph") {
        let ic = s + 1;
        for (const child of block.children) {
          const childSize = nodeSize(child);
          const cs = ic;
          const ce = ic + childSize;
          ic = ce;
          if (ce <= from || cs >= to) continue;
          sets.push(canonicalizeMarks(child.marks));
        }
      } else if (block.kind === "table") {
        let rc = s + 1;
        for (const row of block.children) {
          const rowSize = nodeSize(row);
          const rs = rc;
          const re = rc + rowSize;
          rc = re;
          if (re <= from || rs >= to) continue;
          let cc = rs + 1;
          for (const cell of row.children) {
            const cellSize = nodeSize(cell);
            const cs = cc;
            const ce = cc + cellSize;
            cc = ce;
            if (ce <= from || cs >= to) continue;
            walkBlocks(cell.children, cs + 1);
          }
        }
      }
    }
  };
  walkBlocks(doc.children, 0);
  return sets;
}

/**
 * Computes the minimal L3 mark operations (supporting both simple toggle marks and parameterized
 * marks with `attrs`) required to make `[from, to)` match `targetMarks`.
 */
export function planFormatPainterMarkOperations(
  doc: DocumentNode,
  from: number,
  to: number,
  targetMarks: MarkSet,
): readonly PlannedFormatPainterCommand[] {
  if (from === to) return [];
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  const rangeMarkSets = collectMarkSetsInRange(doc, lo, hi);
  const effectiveSets =
    rangeMarkSets.length > 0 ? rangeMarkSets : [canonicalizeMarks(extractMarksAtPos(doc, lo))];
  const normalizedTarget = canonicalizeMarks(targetMarks);
  const ops: PlannedFormatPainterCommand[] = [];

  for (const markType of MARK_ORDER) {
    const tgt = findMarkByType(normalizedTarget, markType);
    const existingOfType = effectiveSets.map((ms) => findMarkByType(ms, markType));
    const toggleCmd = isSimpleMarkType(markType) ? SIMPLE_MARK_TOGGLE_COMMAND[markType] : undefined;

    if (tgt !== undefined) {
      const allMatchTarget = existingOfType.every((cur) => cur !== undefined && sameMark(cur, tgt));
      if (allMatchTarget) continue;
      const anyHasAttrs =
        getMarkAttrs(tgt) !== undefined ||
        existingOfType.some((cur) => cur !== undefined && getMarkAttrs(cur) !== undefined);
      if (toggleCmd && !anyHasAttrs) {
        ops.push({ commandId: toggleCmd, markOp: { op: "add", mark: tgt } });
      } else {
        ops.push({
          commandId: "set_mark",
          params: { mark: tgt, op: "add" },
          markOp: { op: "add", mark: tgt },
        });
      }
    } else {
      const anyPresent = existingOfType.some((cur) => cur !== undefined);
      if (!anyPresent) continue;
      const anyHasAttrs = existingOfType.some(
        (cur) => cur !== undefined && getMarkAttrs(cur) !== undefined,
      );
      if (toggleCmd && !anyHasAttrs) {
        ops.push({ commandId: toggleCmd, markOp: { op: "remove", mark: markType } });
      } else {
        ops.push({
          commandId: "set_mark",
          params: { mark: markType, op: "remove" },
          markOp: { op: "remove", mark: markType },
        });
      }
    }
  }
  return ops;
}

/**
 * Computes the minimal command IDs required to make the range `[from, to)` match
 * `targetMarks` without hardcoding `MarkType` lists outside L0/L3.
 */
export function planFormatPainterMarkCommands(
  doc: DocumentNode,
  from: number,
  to: number,
  targetMarks: MarkSet,
): readonly CommandId[] {
  return planFormatPainterMarkOperations(doc, from, to, targetMarks).map((op) => op.commandId);
}

/**
 * Single authoritative L3 exit for Format Painter mark synchronization.
 * Validates admission and mark payloads, computes the minimal set of `MarkStep`s required to align
 * the active non-empty selection with `targetMarks`, and seals them into ONE atomic
 * `SealedTransaction` so multi-mark Format Painter actions commit, replicate, and Undo/Redo in a
 * single step.
 */
export function applyFormatPainterMarks(
  state: EngineStateSnapshot,
  targetMarks: MarkSet,
): CommandExecutionOutcome {
  const admission = evaluateCommandAdmission(state, "set_mark");
  if (!admission.allowed) {
    return denialResponse(admission.denialCode);
  }
  const { doc, selection } = state;
  if (selection.empty || selection.anchor === selection.head) {
    return { status: "noop", nextState: state };
  }
  for (const mark of targetMarks) {
    if (!isValidMark(mark)) {
      return denialResponse("INVALID_MARK_PAYLOAD");
    }
    const normalized = normalizeMark(mark);
    if (!isSimpleMarkType(getMarkType(normalized)) && typeof normalized === "string") {
      return denialResponse("INVALID_MARK_PAYLOAD");
    }
  }
  const ops = planFormatPainterMarkOperations(doc, selection.from, selection.to, targetMarks);
  if (ops.length === 0) {
    return { status: "noop", nextState: state };
  }
  const draftSteps: Step[] = ops.map((op) => ({
    kind: "mark",
    op: op.markOp.op,
    from: selection.from,
    to: selection.to,
    mark: normalizeMark(op.markOp.mark),
  }));
  const sealed = sealTransaction({
    before: state,
    commandId: "set_mark",
    historyCoalesce: false,
    draftSteps,
  });
  return sealed.ok
    ? { status: "executed", transaction: sealed.transaction, nextState: sealed.transaction.after }
    : denialResponse(sealed.denialCode, sealed.diagnostic);
}
