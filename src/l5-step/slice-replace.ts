import {
  type AnyDocNode,
  type BlockNode,
  type ContainerNode,
  createText,
  type DocumentNode,
  getElementBehavior,
  type InlineNode,
  nodeSize,
  normalizeInlineChildren,
  type ParagraphNode,
  resolvePos,
  type TableCellNode,
  type TableNode,
  type TableRowNode,
} from "../l0-model/index.ts";

/**
 * Tree fragment with explicit open depths on left (`openStart`) and right (`openEnd`).
 * Net token size = sum(nodeSize(c)) - openStart - openEnd.
 */
export class Slice {
  public static readonly EMPTY = new Slice([], 0, 0);

  public readonly content: readonly AnyDocNode[];
  public readonly openStart: number;
  public readonly openEnd: number;
  public readonly size: number;

  public constructor(content: readonly AnyDocNode[], openStart = 0, openEnd = 0) {
    if (openStart < 0 || openEnd < 0) {
      throw new RangeError(`Slice openStart/openEnd must be >= 0 (got ${openStart}, ${openEnd}).`);
    }
    this.content = content;
    this.openStart = openStart;
    this.openEnd = openEnd;
    let raw = 0;
    for (const item of content) raw += nodeSize(item);
    this.size = raw - openStart - openEnd;
  }

  public isEmpty(): boolean {
    return this.content.length === 0 && this.openStart === 0 && this.openEnd === 0;
  }
}

function rebuildContainerWithChildren<T extends ContainerNode>(
  template: T,
  children: readonly AnyDocNode[],
  overrideAttrs?: unknown,
  overrideId?: string,
): T {
  const id = overrideId ?? template.id;
  if (template.kind === "paragraph") {
    return {
      kind: "paragraph",
      id,
      attrs: (overrideAttrs as ParagraphNode["attrs"] | undefined) ?? template.attrs,
      children: normalizeInlineChildren(children as readonly InlineNode[]),
    } as T;
  }
  if (template.kind === "document") {
    return {
      kind: "document",
      id,
      attrs: (overrideAttrs as DocumentNode["attrs"] | undefined) ?? template.attrs,
      children: children as readonly BlockNode[],
    } as T;
  }
  if (template.kind === "table") {
    return {
      kind: "table",
      id,
      attrs: (overrideAttrs as TableNode["attrs"] | undefined) ?? template.attrs,
      children: children as readonly TableRowNode[],
    } as T;
  }
  if (template.kind === "table_row") {
    return {
      kind: "table_row",
      id,
      attrs: (overrideAttrs as TableRowNode["attrs"] | undefined) ?? template.attrs,
      children: children as readonly TableCellNode[],
    } as T;
  }
  return {
    kind: "table_cell",
    id,
    attrs: (overrideAttrs as TableCellNode["attrs"] | undefined) ?? template.attrs,
    children: children as readonly BlockNode[],
  } as T;
}

function cutBetween(
  container: ContainerNode,
  fromOffset: number,
  toOffset: number,
): { nodes: AnyDocNode[]; openStart: number; openEnd: number } {
  const out: AnyDocNode[] = [];
  let openStart = 0;
  let openEnd = 0;
  let cursor = 0;

  for (const child of container.children) {
    const size = nodeSize(child);
    const childStart = cursor;
    const childEnd = cursor + size;
    cursor = childEnd;

    if (childEnd <= fromOffset || childStart >= toOffset) continue;

    if (child.kind === "text") {
      const s = Math.max(0, fromOffset - childStart);
      const e = Math.min(size, toOffset - childStart);
      if (e > s) {
        out.push(
          s === 0 && e === size ? child : createText(child.text.slice(s, e), child.marks, child.id),
        );
      }
      continue;
    }

    if (!getElementBehavior(child.kind).isContainer) {
      if (fromOffset <= childStart && childEnd <= toOffset) {
        out.push(child);
      }
      continue;
    }

    const sub = child as ContainerNode;
    const openLeft = fromOffset > childStart;
    const openRight = toOffset < childEnd;
    if (!openLeft && !openRight) {
      out.push(sub);
      continue;
    }

    const innerFrom = openLeft ? fromOffset - (childStart + 1) : 0;
    const innerTo = openRight ? toOffset - (childStart + 1) : size - 2;
    const inner = cutBetween(sub, innerFrom, innerTo);
    const wrapped = rebuildContainerWithChildren(sub, inner.nodes);
    if (openLeft && out.length === 0) {
      openStart = 1 + inner.openStart;
    }
    if (openRight) {
      openEnd = 1 + inner.openEnd;
    }
    out.push(wrapped);
  }

  return { nodes: out, openStart, openEnd };
}

/** Extracts the exact invertible `Slice` between `[from, to]` in `doc` (optionally anchored at `forcedDepth`). */
export function sliceDoc(doc: DocumentNode, from: number, to: number, forcedDepth?: number): Slice {
  const $from = resolvePos(doc, from);
  if (from === to) {
    if (forcedDepth !== undefined && forcedDepth < $from.depth) {
      const openDepth = $from.depth - forcedDepth;
      let shell: ContainerNode = rebuildContainerWithChildren($from.path[$from.depth]!.node, []);
      for (let d = $from.depth - 1; d > forcedDepth; d -= 1) {
        shell = rebuildContainerWithChildren($from.path[d]!.node, [shell]);
      }
      return new Slice([shell], openDepth, openDepth);
    }
    return Slice.EMPTY;
  }
  const $to = resolvePos(doc, to);

  let sharedDepth = 0;
  const minDepth = Math.min($from.depth, $to.depth);
  while (
    sharedDepth < minDepth &&
    $from.path[sharedDepth + 1]!.node === $to.path[sharedDepth + 1]!.node
  ) {
    sharedDepth += 1;
  }

  const useDepth =
    forcedDepth !== undefined ? Math.max(0, Math.min(sharedDepth, forcedDepth)) : sharedDepth;
  const targetParent = $from.path[useDepth]!.node;
  const baseStart = $from.path[useDepth]!.contentStartPos;
  const cut = cutBetween(targetParent, from - baseStart, to - baseStart);
  return new Slice(cut.nodes, cut.openStart, cut.openEnd);
}

function splitLeft(
  container: ContainerNode,
  offset: number,
): { nodes: AnyDocNode[]; openDepth: number } {
  const out: AnyDocNode[] = [];
  let cursor = 0;

  for (const child of container.children) {
    const size = nodeSize(child);
    const childStart = cursor;
    const childEnd = cursor + size;
    cursor = childEnd;

    if (offset <= childStart) break;
    if (offset >= childEnd) {
      out.push(child);
      continue;
    }

    if (child.kind === "text") {
      const cutLen = offset - childStart;
      if (cutLen > 0) {
        out.push(createText(child.text.slice(0, cutLen), child.marks, child.id));
      }
      return { nodes: out, openDepth: 0 };
    }

    if (getElementBehavior(child.kind).isContainer) {
      const sub = child as ContainerNode;
      const inner = splitLeft(sub, offset - (childStart + 1));
      out.push(rebuildContainerWithChildren(sub, inner.nodes));
      return { nodes: out, openDepth: 1 + inner.openDepth };
    }
  }

  return { nodes: out, openDepth: 0 };
}

function splitRight(
  container: ContainerNode,
  offset: number,
): { nodes: AnyDocNode[]; openDepth: number } {
  const out: AnyDocNode[] = [];
  let openDepth = 0;
  let cursor = 0;

  for (const child of container.children) {
    const size = nodeSize(child);
    const childStart = cursor;
    const childEnd = cursor + size;
    cursor = childEnd;

    if (offset >= childEnd) continue;
    if (offset <= childStart) {
      out.push(child);
      continue;
    }

    if (child.kind === "text") {
      const startIdx = offset - childStart;
      if (startIdx < size) {
        out.push(createText(child.text.slice(startIdx), child.marks, child.id));
      }
      continue;
    }

    if (getElementBehavior(child.kind).isContainer) {
      const sub = child as ContainerNode;
      const inner = splitRight(sub, offset - (childStart + 1));
      out.push(rebuildContainerWithChildren(sub, inner.nodes));
      openDepth = 1 + inner.openDepth;
    }
  }

  return { nodes: out, openDepth };
}

/**
 * Joins two adjacent fragments where `left`'s last element is open to `depth` and `right`'s first
 * element is open to `depth`.
 * Physical Law (`preserve-left` from Domain 05): when `keepLeftIdentity === true`, the left open
 * container retains its original `id` (and `attrs` unless `preferRightAttrs` is true).
 * When `keepLeftIdentity === false` (joining a newly inserted slice block onto the right suffix),
 * the new slice block's `id` and `attrs` are preserved!
 */
function joinFragments(
  left: readonly AnyDocNode[],
  right: readonly AnyDocNode[],
  depth: number,
  keepLeftIdentity: boolean,
  preferRightAttrs = false,
): AnyDocNode[] {
  if (depth === 0 || left.length === 0 || right.length === 0) {
    return [...left, ...right];
  }
  const leftOpen = left[left.length - 1] as ContainerNode;
  const rightOpen = right[0] as ContainerNode;
  if (leftOpen.kind !== rightOpen.kind) {
    throw new Error(
      `Cannot stitch mismatched container kinds '${leftOpen.kind}' and '${rightOpen.kind}' at depth ${depth}.`,
    );
  }
  const mergedChildren = joinFragments(
    leftOpen.children,
    rightOpen.children,
    depth - 1,
    keepLeftIdentity,
    preferRightAttrs,
  );
  const template = keepLeftIdentity ? leftOpen : rightOpen;
  const chosenAttrs = preferRightAttrs ? rightOpen.attrs : template.attrs;
  const stitched = rebuildContainerWithChildren(template, mergedChildren, chosenAttrs, template.id);
  return [...left.slice(0, -1), stitched, ...right.slice(1)];
}

/**
 * Pure algebraic tree replacement (`ReplaceStep` engine).
 * Untouched sibling subtrees keep exact `===` object reference identity for O(1) L8 layout reuse.
 */
export function replaceDoc(
  doc: DocumentNode,
  from: number,
  to: number,
  slice: Slice,
  preferSliceAttrsOnJoin = false,
): DocumentNode {
  if (from === to && slice.isEmpty()) {
    return doc;
  }
  const $from = resolvePos(doc, from);
  const $to = resolvePos(doc, to);

  let sharedDepth = 0;
  const minDepth = Math.min($from.depth, $to.depth);
  while (
    sharedDepth < minDepth &&
    $from.path[sharedDepth + 1]!.node === $to.path[sharedDepth + 1]!.node
  ) {
    sharedDepth += 1;
  }

  const targetDepth = slice.content.length === 0 ? sharedDepth : $from.depth - slice.openStart;
  if (targetDepth < 0 || targetDepth > sharedDepth) {
    throw new RangeError(
      `Slice openStart (${slice.openStart}) produces invalid targetDepth (${targetDepth}) vs sharedDepth (${sharedDepth}).`,
    );
  }
  if (slice.content.length > 0 && $to.depth - slice.openEnd !== targetDepth) {
    throw new RangeError(
      `Slice openEnd (${slice.openEnd}) mismatches targetDepth (${targetDepth}) at $to.depth (${$to.depth}).`,
    );
  }

  const replaceAtDepth = (current: ContainerNode, depth: number): ContainerNode => {
    if (depth < targetDepth) {
      const childIdx = $from.path[depth]!.childIndex;
      const oldChild = current.children[childIdx] as ContainerNode;
      const newChild = replaceAtDepth(oldChild, depth + 1);
      if (newChild === oldChild) return current;
      const nextChildren = current.children.slice() as AnyDocNode[];
      nextChildren[childIdx] = newChild;
      return rebuildContainerWithChildren(current, nextChildren);
    }

    const baseStart = $from.path[depth]!.contentStartPos;
    const left = splitLeft(current, from - baseStart);
    const right = splitRight(current, to - baseStart);

    if (slice.content.length === 0) {
      if (left.openDepth !== right.openDepth) {
        throw new Error(
          `Unbalanced empty-slice stitch: left openDepth=${left.openDepth} vs right openDepth=${right.openDepth}.`,
        );
      }
      const joined = joinFragments(left.nodes, right.nodes, left.openDepth, true, false);
      return rebuildContainerWithChildren(current, joined);
    }

    if (left.openDepth !== slice.openStart || right.openDepth !== slice.openEnd) {
      throw new Error(
        `Slice open depths (${slice.openStart}, ${slice.openEnd}) do not match cut depths (${left.openDepth}, ${right.openDepth}).`,
      );
    }

    const withSlice = joinFragments(
      left.nodes,
      slice.content,
      slice.openStart,
      true,
      preferSliceAttrsOnJoin,
    );
    const full = joinFragments(withSlice, right.nodes, slice.openEnd, true, false);
    return rebuildContainerWithChildren(current, full);
  };

  return replaceAtDepth(doc, 0) as DocumentNode;
}
