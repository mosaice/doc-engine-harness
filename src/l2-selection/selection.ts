import {
  asTokenPos,
  type Brand,
  type ContainerNode,
  canonicalizeMarks,
  contentSize,
  type DocumentNode,
  type ElementKind,
  extractParagraphPlainText,
  isSoleObjectSelectionKind,
  type MarkSet,
  nodeSize,
  resolvePos,
  serializeMarkSetKey,
  type TableNode,
  type TokenPos,
} from "../l0-model/index.ts";
import type { Mapping } from "../l5-step/index.ts";

export type CaretAffinity = "backward" | "forward";

export type SelectionWriteSource =
  | "local_command"
  | "pointer_hit"
  | "keyboard_nav"
  | "transaction_map"
  | "history_restore"
  | "remote_rebase"
  | "init";

export interface TextSelectionShape {
  readonly kind: "text";
  readonly anchor: TokenPos;
  readonly head: TokenPos;
  readonly from: TokenPos;
  readonly to: TokenPos;
  readonly empty: boolean;
  readonly affinity: CaretAffinity;
  /** Law G1: pending marks live here instead of creating 0-width empty text leaves in the tree. */
  readonly storedMarks: MarkSet;
  /** True when `storedMarks` was explicitly set by a formatting command (so `[]` overrides adjacent marks). */
  readonly storedMarksExplicit?: boolean;
}

export interface NodeSelectionShape {
  readonly kind: "node";
  readonly from: TokenPos;
  readonly to: TokenPos;
  readonly anchor: TokenPos;
  readonly head: TokenPos;
  readonly empty: false;
  readonly nodeKind: ElementKind;
  readonly affinity: CaretAffinity;
  readonly storedMarks: MarkSet;
}

export interface CellSelectionShape {
  readonly kind: "cell";
  readonly tablePos: TokenPos;
  readonly anchorCellPos: TokenPos;
  readonly headCellPos: TokenPos;
  readonly cellPositions: readonly TokenPos[];
  readonly from: TokenPos;
  readonly to: TokenPos;
  readonly anchor: TokenPos;
  readonly head: TokenPos;
  readonly empty: false;
  readonly affinity: CaretAffinity;
  readonly storedMarks: MarkSet;
}

export type SelectionShape = TextSelectionShape | NodeSelectionShape | CellSelectionShape;

/**
 * Compile-time Branded Canonical Selection.
 * Impossible to construct without routing through `commitSelectionWrite` (the sole L2 write gate).
 */
export type CanonicalSelection = Brand<SelectionShape, "CanonicalSelection">;

export type SelectionCandidate =
  | {
      readonly kind: "text";
      readonly anchor: number;
      readonly head: number;
      readonly affinity?: CaretAffinity;
      readonly storedMarks?: MarkSet;
    }
  | {
      readonly kind: "node";
      readonly pos: number;
    }
  | {
      readonly kind: "cell";
      readonly tablePos: number;
      readonly anchorCellPos: number;
      readonly headCellPos: number;
    };

function findNearestInlineTextblockPos(doc: DocumentNode, rawPos: number, dir: 1 | -1 = 1): number {
  const max = contentSize(doc);
  const clamped = Math.max(0, Math.min(max, rawPos));
  const $pos = resolvePos(doc, clamped);
  if ($pos.parent.kind === "paragraph") {
    return clamped;
  }

  // Search outward in preferred direction, then opposite direction
  for (const stepDir of [dir, (dir === 1 ? -1 : 1) as 1 | -1]) {
    let probe = clamped + stepDir;
    while (probe >= 0 && probe <= max) {
      const $probe = resolvePos(doc, probe);
      if ($probe.parent.kind === "paragraph") {
        return probe;
      }
      probe += stepDir;
    }
  }

  return clamped;
}

function collectRectCellPositions(
  table: TableNode,
  tableOpenPos: number,
  anchorCellPos: number,
  headCellPos: number,
): TokenPos[] {
  interface CellCoord {
    pos: number;
    row: number;
    col: number;
  }
  const coords: CellCoord[] = [];
  let rowCursor = tableOpenPos + 1;
  for (let r = 0; r < table.children.length; r += 1) {
    const row = table.children[r]!;
    let cellCursor = rowCursor + 1;
    for (let c = 0; c < row.children.length; c += 1) {
      const cell = row.children[c]!;
      coords.push({ pos: cellCursor, row: r, col: c });
      cellCursor += nodeSize(cell);
    }
    rowCursor += nodeSize(row);
  }

  const a = coords.find((x) => x.pos === anchorCellPos);
  const h = coords.find((x) => x.pos === headCellPos);
  if (!a || !h) {
    throw new RangeError(
      `CellSelection anchor (${anchorCellPos}) or head (${headCellPos}) not found in table at ${tableOpenPos}.`,
    );
  }

  const minR = Math.min(a.row, h.row);
  const maxR = Math.max(a.row, h.row);
  const minC = Math.min(a.col, h.col);
  const maxC = Math.max(a.col, h.col);

  return coords
    .filter((x) => x.row >= minR && x.row <= maxR && x.col >= minC && x.col <= maxC)
    .map((x) => x.pos as TokenPos);
}

/**
 * Classifies mixed body <-> table selections (Domain 02 §2.4 `composeTableBodySelection` & Domain 03 §2.3).
 */
export interface MixedTableSelectionInfo {
  readonly isMixed: boolean;
  readonly direction: "forward_into_table" | "backward_out_of_table";
  readonly bodyIsBeforeTable: boolean;
  readonly anchorAtParagraphStart: boolean;
  readonly coversEntireTable: boolean;
  readonly bodyPos: number;
  readonly paraOpenPos: number;
  readonly paraClosePos: number;
  readonly tableOpenPos: number;
  readonly tableClosePos: number;
  readonly rowIndex: number;
  readonly totalRows: number;
  readonly rowPos: number;
  readonly rowEnd: number;
}

export function inspectMixedTableSelection(
  doc: DocumentNode,
  anchor: number,
  head: number,
): MixedTableSelectionInfo | null {
  if (anchor === head) return null;
  const $a = resolvePos(doc, anchor);
  const $h = resolvePos(doc, head);

  const findTopTableFrame = (
    frames: typeof $a.path,
  ): {
    tablePos: number;
    tableClosePos: number;
    tableNode: TableNode;
    rowIndex: number;
    rowPos: number;
    rowEnd: number;
  } | null => {
    for (let d = 1; d < frames.length; d += 1) {
      const current = frames[d]!.node;
      if (current.kind === "table" && d + 1 < frames.length) {
        const tablePos = frames[d]!.contentStartPos - 1;
        const tableClosePos = tablePos + nodeSize(current);
        const rowIdx = frames[d]!.childIndex;
        const rowPos = frames[d + 1]!.contentStartPos - 1;
        const rowNode = current.children[rowIdx]!;
        return {
          tablePos,
          tableClosePos,
          tableNode: current,
          rowIndex: rowIdx,
          rowPos,
          rowEnd: rowPos + nodeSize(rowNode),
        };
      }
    }
    return null;
  };

  const findTopParagraphBounds = (
    frames: typeof $a.path,
  ): { paraOpenPos: number; paraClosePos: number } | null => {
    if (frames.length >= 2 && frames[1]!.node.kind === "paragraph") {
      const openPos = frames[1]!.contentStartPos - 1;
      return {
        paraOpenPos: openPos,
        paraClosePos: openPos + nodeSize(frames[1]!.node),
      };
    }
    return null;
  };

  const aTbl = findTopTableFrame($a.path);
  const hTbl = findTopTableFrame($h.path);

  if ((aTbl === null) === (hTbl === null)) {
    return null;
  }

  const forward = anchor < head;
  if (aTbl === null && hTbl !== null) {
    const pBounds = findTopParagraphBounds($a.path);
    if (!pBounds) return null;
    const bodyIsBeforeTable = pBounds.paraOpenPos < hTbl.tablePos;
    const totalRows = hTbl.tableNode.children.length;
    const coversEntireTable = bodyIsBeforeTable
      ? hTbl.rowIndex === totalRows - 1
      : hTbl.rowIndex === 0;
    return {
      isMixed: true,
      direction: forward ? "forward_into_table" : "backward_out_of_table",
      bodyIsBeforeTable,
      anchorAtParagraphStart: $a.parent.kind === "paragraph" && $a.parentOffset === 0,
      coversEntireTable,
      bodyPos: anchor,
      paraOpenPos: pBounds.paraOpenPos,
      paraClosePos: pBounds.paraClosePos,
      tableOpenPos: hTbl.tablePos,
      tableClosePos: hTbl.tableClosePos,
      rowIndex: hTbl.rowIndex,
      totalRows,
      rowPos: hTbl.rowPos,
      rowEnd: hTbl.rowEnd,
    };
  }

  const tbl = aTbl!;
  const pBounds = findTopParagraphBounds($h.path);
  if (!pBounds) return null;
  const bodyIsBeforeTable = pBounds.paraOpenPos < tbl.tablePos;
  const totalRows = tbl.tableNode.children.length;
  const coversEntireTable = bodyIsBeforeTable ? tbl.rowIndex === totalRows - 1 : tbl.rowIndex === 0;

  return {
    isMixed: true,
    direction: "backward_out_of_table",
    bodyIsBeforeTable,
    anchorAtParagraphStart: false,
    coversEntireTable,
    bodyPos: head,
    paraOpenPos: pBounds.paraOpenPos,
    paraClosePos: pBounds.paraClosePos,
    tableOpenPos: tbl.tablePos,
    tableClosePos: tbl.tableClosePos,
    rowIndex: tbl.rowIndex,
    totalRows,
    rowPos: tbl.rowPos,
    rowEnd: tbl.rowEnd,
  };
}

/**
 * Sole Selection Write Gate (`commitSelectionWrite`, Domain 02 §2.1).
 * Every selection creation/mutation in the entire engine MUST pass through this single gate,
 * which normalizes multi-form paths into canonical token coordinates, enforces Case S8 sole-object
 * promotion, and upgrades same-table cross-cell ranges into polymorphic `CellSelection`.
 */
export function commitSelectionWrite(
  doc: DocumentNode,
  candidate: SelectionCandidate,
  _source: SelectionWriteSource = "local_command",
): CanonicalSelection {
  if (candidate.kind === "node") {
    const from = asTokenPos(doc, candidate.pos);
    const $pos = resolvePos(doc, from);
    const after = $pos.nodeAfter;
    if (!after || after.kind === "text") {
      throw new RangeError(
        `NodeSelection at pos ${from} does not point at an atomic or block node.`,
      );
    }
    const to = asTokenPos(doc, from + nodeSize(after));
    const shape: NodeSelectionShape = {
      kind: "node",
      from,
      to,
      anchor: from,
      head: to,
      empty: false,
      nodeKind: after.kind,
      affinity: "forward",
      storedMarks: [],
    };
    return shape as CanonicalSelection;
  }

  if (candidate.kind === "cell") {
    const tablePos = asTokenPos(doc, candidate.tablePos);
    const $tbl = resolvePos(doc, tablePos);
    if ($tbl.nodeAfter?.kind !== "table") {
      throw new RangeError(`CellSelection tablePos ${tablePos} does not open a table node.`);
    }
    const table = $tbl.nodeAfter;
    const cellPositions = collectRectCellPositions(
      table,
      tablePos,
      candidate.anchorCellPos,
      candidate.headCellPos,
    );
    const firstCellPos = cellPositions[0]!;
    const lastCellPos = cellPositions[cellPositions.length - 1]!;
    const $lastCell = resolvePos(doc, lastCellPos);
    const lastCellSize = nodeSize($lastCell.nodeAfter!);
    const shape: CellSelectionShape = {
      kind: "cell",
      tablePos,
      anchorCellPos: asTokenPos(doc, candidate.anchorCellPos),
      headCellPos: asTokenPos(doc, candidate.headCellPos),
      cellPositions,
      from: firstCellPos,
      to: asTokenPos(doc, lastCellPos + lastCellSize),
      anchor: asTokenPos(doc, candidate.anchorCellPos),
      head: asTokenPos(doc, candidate.headCellPos),
      empty: false,
      affinity: "forward",
      storedMarks: [],
    };
    return shape as CanonicalSelection;
  }

  // Text candidate: snap container-boundary positions to nearest valid paragraph inline position
  const snappedAnchor = findNearestInlineTextblockPos(
    doc,
    candidate.anchor,
    candidate.anchor <= candidate.head ? 1 : -1,
  );
  const snappedHead = findNearestInlineTextblockPos(
    doc,
    candidate.head,
    candidate.head >= candidate.anchor ? -1 : 1,
  );

  const anchor = asTokenPos(doc, snappedAnchor);
  const head = asTokenPos(doc, snappedHead);
  const from = Math.min(anchor, head) as TokenPos;
  const to = Math.max(anchor, head) as TokenPos;

  // Check if anchor & head sit in two different cells of the SAME table -> promote to CellSelection!
  if (from < to) {
    const $a = resolvePos(doc, anchor);
    const $h = resolvePos(doc, head);
    const findEnclosingCell = (
      frames: typeof $a.path,
    ): { tablePos: number; cellPos: number } | null => {
      for (let d = frames.length - 1; d >= 1; d -= 1) {
        if (frames[d]!.node.kind === "table_cell") {
          const cellPos = frames[d]!.contentStartPos - 1;
          for (let td = d - 1; td >= 1; td -= 1) {
            if (frames[td]!.node.kind === "table") {
              return { tablePos: frames[td]!.contentStartPos - 1, cellPos };
            }
          }
        }
      }
      return null;
    };

    const cellA = findEnclosingCell($a.path);
    const cellH = findEnclosingCell($h.path);
    if (cellA && cellH && cellA.tablePos === cellH.tablePos && cellA.cellPos !== cellH.cellPos) {
      return commitSelectionWrite(
        doc,
        {
          kind: "cell",
          tablePos: cellA.tablePos,
          anchorCellPos: cellA.cellPos,
          headCellPos: cellH.cellPos,
        },
        _source,
      );
    }

    // Case S8 (Domain 02 §3): A range covering SOLELY a single inline object (e.g. inline_image)
    // canonicalizes to NodeSelection; mixed text + image remains TextSelection.
    if (to - from === 1) {
      const $f = resolvePos(doc, from);
      if ($f.nodeAfter && isSoleObjectSelectionKind($f.nodeAfter.kind)) {
        return commitSelectionWrite(doc, { kind: "node", pos: from }, _source);
      }
    }
  }

  const storedMarksExplicit = from === to && candidate.storedMarks !== undefined;
  const storedMarks = from === to ? canonicalizeMarks(candidate.storedMarks) : [];
  const shape: TextSelectionShape = {
    kind: "text",
    anchor,
    head,
    from,
    to,
    empty: from === to,
    affinity: candidate.affinity ?? "forward",
    storedMarks,
    ...(storedMarksExplicit ? { storedMarksExplicit: true } : {}),
  };
  return shape as CanonicalSelection;
}

/**
 * Deterministic comparison key (Domain 02 §2.1 & Case S14).
 * Replaces non-idempotent published-view deep equality in Undo coalescing & dirty checks.
 */
export function selectionComparisonKey(sel: CanonicalSelection): string {
  const marksKey = serializeMarkSetKey(sel.storedMarks);
  if (sel.kind === "cell") {
    return `cell:${sel.tablePos}:${sel.anchorCellPos}->${sel.headCellPos}:${marksKey}`;
  }
  if (sel.kind === "node") {
    return `node:${sel.nodeKind}:${sel.from}..${sel.to}`;
  }
  const explicitKey = sel.storedMarksExplicit ? "!" : "";
  return `text:${sel.anchor}->${sel.head}:${sel.affinity}:${explicitKey}[${marksKey}]`;
}

/** Maps a canonical selection forward across an L5 `Mapping` and re-seals through the sole gate. */
export function mapSelectionThroughMapping(
  nextDoc: DocumentNode,
  sel: CanonicalSelection,
  mapping: Mapping,
): CanonicalSelection {
  if (mapping.maps.length === 0) {
    return commitSelectionWrite(
      nextDoc,
      sel.kind === "cell"
        ? {
            kind: "cell",
            tablePos: sel.tablePos,
            anchorCellPos: sel.anchorCellPos,
            headCellPos: sel.headCellPos,
          }
        : sel.kind === "node"
          ? { kind: "node", pos: sel.from }
          : {
              kind: "text",
              anchor: sel.anchor,
              head: sel.head,
              affinity: sel.affinity,
              ...(sel.storedMarks.length > 0 || sel.storedMarksExplicit
                ? { storedMarks: sel.storedMarks }
                : {}),
            },
      "transaction_map",
    );
  }

  if (sel.kind === "cell") {
    const tRes = mapping.mapResult(sel.tablePos, 1);
    const aRes = mapping.mapResult(sel.anchorCellPos, 1);
    const hRes = mapping.mapResult(sel.headCellPos, 1);
    if (!tRes.deleted && !aRes.deleted && !hRes.deleted) {
      const max = contentSize(nextDoc);
      if (tRes.pos < max) {
        const $t = resolvePos(nextDoc, tRes.pos);
        if ($t.nodeAfter && $t.nodeAfter.kind === "table") {
          try {
            return commitSelectionWrite(
              nextDoc,
              {
                kind: "cell",
                tablePos: tRes.pos,
                anchorCellPos: aRes.pos,
                headCellPos: hRes.pos,
              },
              "transaction_map",
            );
          } catch {
            // Table cells changed shape; fall back to collapsed caret at mapped anchor
          }
        }
      }
    }
    const fallbackPos = Math.min(contentSize(nextDoc), mapping.map(sel.from, 1));
    return commitSelectionWrite(
      nextDoc,
      { kind: "text", anchor: fallbackPos, head: fallbackPos },
      "transaction_map",
    );
  }

  const mappedAnchor = mapping.map(sel.anchor, sel.empty ? 1 : sel.anchor <= sel.head ? 1 : -1);
  const mappedHead = mapping.map(sel.head, sel.empty ? 1 : sel.head >= sel.anchor ? -1 : 1);
  return commitSelectionWrite(
    nextDoc,
    {
      kind: "text",
      anchor: mappedAnchor,
      head: mappedHead,
      affinity: sel.affinity,
      ...(mappedAnchor === mappedHead &&
      (sel.storedMarks.length > 0 || (sel.kind === "text" && sel.storedMarksExplicit))
        ? { storedMarks: sel.storedMarks }
        : {}),
    },
    "transaction_map",
  );
}

/** Finds enclosing container of `targetKind` from a resolved position. */
export function findAncestorOfKind(
  doc: DocumentNode,
  pos: number,
  targetKind: ContainerNode["kind"],
): { readonly node: ContainerNode; readonly openPos: number; readonly depth: number } | null {
  const $p = resolvePos(doc, pos);
  for (let d = $p.path.length - 1; d >= 0; d -= 1) {
    const frame = $p.path[d]!;
    if (frame.node.kind === targetKind) {
      return {
        node: frame.node,
        openPos: d === 0 ? -1 : frame.contentStartPos - 1,
        depth: d,
      };
    }
  }
  return null;
}

/**
 * Steps a caret horizontally by one logical unit (`-1` or `+1`) across paragraph positions,
 * skipping over container boundaries and UTF-16 surrogate pairs.
 */
export function stepHorizontalPosFallback(
  doc: DocumentNode,
  currentPos: number,
  delta: -1 | 1,
): number {
  const maxPos = Math.max(1, contentSize(doc) - 1);
  let next = currentPos + delta;

  while (next >= 1 && next <= maxPos) {
    const resolved = resolvePos(doc, next);
    if (resolved.parent.kind === "paragraph") {
      const text = extractParagraphPlainText(resolved.parent);
      const rel = resolved.parentOffset;
      if (rel > 0 && rel < text.length) {
        const prevCode = text.charCodeAt(rel - 1);
        const currCode = text.charCodeAt(rel);
        if (prevCode >= 0xd800 && prevCode <= 0xdbff && currCode >= 0xdc00 && currCode <= 0xdfff) {
          next += delta;
          continue;
        }
      }
      return next;
    }
    next += delta;
  }
  return currentPos;
}
