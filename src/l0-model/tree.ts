import { getElementBehavior, isAllowedChildKind, isZeroWidthMarkerKind } from "./spec-derived.ts";
import {
  type AnnotationTable,
  type AnyDocNode,
  type BlockNode,
  type ContainerNode,
  DEFAULT_SECTION_PROPS,
  type DocumentAttrs,
  type DocumentNode,
  type InlineAtomKind,
  type InlineAtomNode,
  type InlineNode,
  type MarkSet,
  type MarkType,
  type ParagraphAttrs,
  type ParagraphNode,
  type PathFrame,
  type ResolvedPos,
  type TableAttrs,
  type TableCellAttrs,
  type TableCellNode,
  type TableNode,
  type TableRowAttrs,
  type TableRowNode,
  type TextNode,
  type TokenPos,
} from "./types.ts";

let nextSyntheticSeq = 1;
export function allocateNodeId(prefix = "n"): string {
  const id = `${prefix}_${nextSyntheticSeq}`;
  nextSyntheticSeq += 1;
  return id;
}

export function resetNodeIdCounterForTests(start = 1): void {
  nextSyntheticSeq = start;
}

const MARK_ORDER: readonly MarkType[] = ["bold", "italic", "underline"];

export function canonicalizeMarks(marks?: readonly MarkType[]): MarkSet {
  if (!marks || marks.length === 0) return [];
  const unique = new Set(marks);
  return MARK_ORDER.filter((m) => unique.has(m));
}

export function sameMarks(a: MarkSet, b: MarkSet): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Enforces Law G1: Empty text leaves never exist as distinct position nodes in paragraphs,
 * and adjacent text runs with identical marks collapse into a single canonical run.
 */
export function normalizeInlineChildren(children: readonly InlineNode[]): readonly InlineNode[] {
  const out: InlineNode[] = [];
  for (const child of children) {
    if (child.kind === "text") {
      if (child.text.length === 0) continue;
      const prev = out[out.length - 1];
      if (prev && prev.kind === "text" && sameMarks(prev.marks, child.marks)) {
        out[out.length - 1] = {
          kind: "text",
          id: prev.id,
          text: prev.text + child.text,
          marks: prev.marks,
        };
      } else {
        const canonical = canonicalizeMarks(child.marks);
        out.push(sameMarks(child.marks, canonical) ? child : { ...child, marks: canonical });
      }
    } else {
      out.push(child);
    }
  }
  return out;
}

export function createText(text: string, marks?: readonly MarkType[], id?: string): TextNode {
  return {
    kind: "text",
    id: id ?? allocateNodeId("txt"),
    text,
    marks: canonicalizeMarks(marks),
  };
}

export function createAtom(
  kind: InlineAtomKind,
  attrs: Readonly<Record<string, string | number | boolean>> = {},
  marks?: readonly MarkType[],
  id?: string,
): InlineAtomNode {
  return {
    kind,
    id: id ?? allocateNodeId(kind),
    attrs,
    marks: canonicalizeMarks(marks),
  };
}

export function createParagraph(
  children: readonly InlineNode[] = [],
  attrs: ParagraphAttrs = {},
  id?: string,
): ParagraphNode {
  return {
    kind: "paragraph",
    id: id ?? allocateNodeId("p"),
    attrs,
    children: normalizeInlineChildren(children),
  };
}

export function createTableCell(
  children: readonly BlockNode[],
  attrs: TableCellAttrs = {},
  id?: string,
): TableCellNode {
  return {
    kind: "table_cell",
    id: id ?? allocateNodeId("tc"),
    attrs,
    children,
  };
}

export function createTableRow(
  children: readonly TableCellNode[],
  attrs: TableRowAttrs = {},
  id?: string,
): TableRowNode {
  return {
    kind: "table_row",
    id: id ?? allocateNodeId("tr"),
    attrs,
    children,
  };
}

export function createTable(
  children: readonly TableRowNode[],
  attrs: TableAttrs = {},
  id?: string,
): TableNode {
  return {
    kind: "table",
    id: id ?? allocateNodeId("tbl"),
    attrs,
    children,
  };
}

export function createDocument(
  children: readonly BlockNode[],
  attrs?: Partial<DocumentAttrs>,
  id?: string,
): DocumentNode {
  return {
    kind: "document",
    id: id ?? allocateNodeId("doc"),
    attrs: {
      sectionProps: attrs?.sectionProps ?? DEFAULT_SECTION_PROPS,
      ...(attrs?.trackRevisions !== undefined ? { trackRevisions: attrs.trackRevisions } : {}),
      ...(attrs?.readOnly !== undefined ? { readOnly: attrs.readOnly } : {}),
    },
    children,
  };
}

/** Size of `node`'s inner content in flat tokens. */
export function contentSize(node: ContainerNode): number {
  let sum = 0;
  for (const child of node.children) {
    sum += nodeSize(child);
  }
  return sum;
}

/** Total token footprint of `node` inside its parent container. */
export function nodeSize(node: AnyDocNode): number {
  if (node.kind === "document") {
    return contentSize(node);
  }
  if (node.kind === "text") {
    return node.text.length;
  }
  const behavior = getElementBehavior(node.kind);
  if (behavior.isContainer) {
    return 2 + contentSize(node as ContainerNode);
  }
  return 1;
}

export function asTokenPos(doc: DocumentNode, rawPos: number): TokenPos {
  const max = contentSize(doc);
  if (!Number.isInteger(rawPos) || rawPos < 0 || rawPos > max) {
    throw new RangeError(`Invalid token position ${rawPos}; valid range is [0, ${max}].`);
  }
  return rawPos as TokenPos;
}

/**
 * Single authoritative predicate (Domain 05): empty paragraph whose sole role is carrying a
 * section boundary (`w:sectPr`). Never consumes list numbering or standalone layout line height.
 */
export function isBodySectionBoundaryCarrier(p: ParagraphNode): boolean {
  if (!p.attrs.sectionProps) return false;
  return p.children.every((ch) => isZeroWidthMarkerKind(ch.kind));
}

/** Resolves flat integer `rawPos` into full ancestor chain and neighbor view (`ResolvedPos`). */
export function resolvePos(doc: DocumentNode, rawPos: number): ResolvedPos {
  const pos = asTokenPos(doc, rawPos);
  const path: PathFrame[] = [];
  let current: ContainerNode = doc;
  let contentStart = 0;
  let offset = rawPos;

  while (true) {
    const children: readonly AnyDocNode[] = current.children;
    let cursor = 0;
    let descended = false;

    for (let i = 0; i < children.length; i += 1) {
      const child = children[i]!;
      const size = nodeSize(child);
      const nextCursor = cursor + size;

      if (offset === cursor) {
        path.push({ node: current, childIndex: i, contentStartPos: contentStart });
        const prev = i > 0 ? children[i - 1]! : null;
        return {
          pos,
          depth: path.length - 1,
          parent: current,
          parentOffset: offset,
          index: i,
          textOffset: 0,
          path,
          nodeBefore: prev,
          nodeAfter: child,
        };
      }

      if (offset < nextCursor) {
        if (child.kind === "text") {
          const textOffset = offset - cursor;
          path.push({ node: current, childIndex: i, contentStartPos: contentStart });
          return {
            pos,
            depth: path.length - 1,
            parent: current,
            parentOffset: offset,
            index: i,
            textOffset,
            path,
            nodeBefore: createText(child.text.slice(0, textOffset), child.marks, child.id),
            nodeAfter: createText(child.text.slice(textOffset), child.marks, child.id),
          };
        }

        const behavior = getElementBehavior(child.kind);
        if (behavior.isContainer) {
          path.push({ node: current, childIndex: i, contentStartPos: contentStart });
          contentStart = contentStart + cursor + 1;
          offset = offset - cursor - 1;
          current = child as ContainerNode;
          descended = true;
          break;
        }
      }

      cursor = nextCursor;
    }

    if (!descended) {
      path.push({ node: current, childIndex: children.length, contentStartPos: contentStart });
      const prev = children.length > 0 ? children[children.length - 1]! : null;
      return {
        pos,
        depth: path.length - 1,
        parent: current,
        parentOffset: offset,
        index: children.length,
        textOffset: 0,
        path,
        nodeBefore: prev,
        nodeAfter: null,
      };
    }
  }
}

export function collectCommentRefPositions(doc: DocumentNode): ReadonlyMap<string, number> {
  const map = new Map<string, number>();
  const walk = (container: ContainerNode, contentStart: number): void => {
    let cursor = 0;
    for (const child of container.children) {
      const size = nodeSize(child);
      if (child.kind === "comment_ref") {
        const cid = String(child.attrs.commentId ?? child.id);
        map.set(cid, contentStart + cursor);
      } else if (getElementBehavior(child.kind).isContainer) {
        walk(child as ContainerNode, contentStart + cursor + 1);
      }
      cursor += size;
    }
  };
  walk(doc, 0);
  return map;
}

export interface SchemaValidationIssue {
  readonly code: string;
  readonly message: string;
}

export function validateDocumentInvariants(
  doc: DocumentNode,
  annotations: AnnotationTable = [],
): readonly SchemaValidationIssue[] {
  const issues: SchemaValidationIssue[] = [];
  const maxPos = contentSize(doc);

  const walk = (node: ContainerNode): void => {
    const spec = getElementBehavior(node.kind);
    if (node.children.length < spec.minChildren) {
      issues.push({
        code: "SCHEMA_MIN_CHILDREN",
        message: `Container '${node.kind}' (${node.id}) has ${node.children.length} children; minimum is ${spec.minChildren}.`,
      });
    }
    let prevTextMarks: MarkSet | null = null;
    for (const child of node.children) {
      if (!isAllowedChildKind(node.kind, child.kind)) {
        issues.push({
          code: "SCHEMA_ILLEGAL_CHILD",
          message: `Illegal child '${child.kind}' inside '${node.kind}' (${node.id}).`,
        });
      }
      if (child.kind === "text") {
        if (child.text.length === 0) {
          issues.push({
            code: "G1_EMPTY_TEXT_LEAF",
            message: `Empty text leaf (${child.id}) violates G1 invariant inside '${node.id}'.`,
          });
        }
        if (prevTextMarks && sameMarks(prevTextMarks, child.marks)) {
          issues.push({
            code: "G1_UNMERGED_TEXT_RUN",
            message: `Adjacent text runs with identical marks were not normalized in '${node.id}'.`,
          });
        }
        prevTextMarks = child.marks;
      } else {
        prevTextMarks = null;
        if (getElementBehavior(child.kind).isContainer) {
          walk(child as ContainerNode);
        }
      }
    }
  };

  walk(doc);

  const commentRefs = collectCommentRefPositions(doc);
  const seenIds = new Set<string>();
  for (const ann of annotations) {
    if (seenIds.has(ann.id)) {
      issues.push({
        code: "ANNOTATION_DUPLICATE_ID",
        message: `Duplicate annotation id '${ann.id}'.`,
      });
    }
    seenIds.add(ann.id);
    if (ann.start < 0 || ann.end < ann.start || ann.end > maxPos) {
      issues.push({
        code: "ANNOTATION_OUT_OF_BOUNDS",
        message: `Annotation '${ann.id}' [${ann.start}, ${ann.end}] out of doc bounds [0, ${maxPos}].`,
      });
    }
    if (ann.kind === "comment" && !commentRefs.has(ann.id)) {
      issues.push({
        code: "COMMENT_ORPHAN_WITHOUT_REF",
        message: `Comment annotation '${ann.id}' survived without its comment_ref token in tree.`,
      });
    }
  }

  return issues;
}

export function extractPlainText(doc: DocumentNode): string {
  const blocks: string[] = [];
  const walkBlocks = (nodes: readonly BlockNode[]): void => {
    for (const b of nodes) {
      if (b.kind === "paragraph") {
        if (isBodySectionBoundaryCarrier(b)) continue;
        let line = "";
        for (const ch of b.children) {
          if (ch.kind === "text") line += ch.text;
          else if (ch.kind === "hard_break") line += "\n";
          else if (ch.kind === "page_number") line += "{PAGE}";
          else if (ch.kind === "num_pages") line += "{NUMPAGES}";
          else if (ch.kind === "inline_image") line += "[IMG]";
          else if (ch.kind === "inline_math") line += `[MATH:${String(ch.attrs.latex ?? "")}]`;
        }
        blocks.push(line);
      } else {
        for (const row of b.children) {
          const cells = row.children.map((cell) => {
            const subDoc = createDocument(cell.children, doc.attrs);
            return extractPlainText(subDoc).replaceAll("\n", " ");
          });
          blocks.push(`| ${cells.join(" | ")} |`);
        }
      }
    }
  };
  walkBlocks(doc.children);
  return blocks.join("\n");
}
