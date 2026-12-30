import {
  type AnnotationEntry,
  type AnnotationTable,
  type AnyDocNode,
  addMark,
  type BlockNode,
  type ContainerNode,
  contentSize,
  createText,
  type DocumentAttrs,
  type DocumentNode,
  findMarkByType,
  getElementBehavior,
  getMarkType,
  type InlineNode,
  type Mark,
  nodeSize,
  normalizeInlineChildren,
  normalizeMark,
  type ParagraphAttrs,
  type ParagraphNode,
  removeMark,
  resolvePos,
  type SectionBreakAttrs,
  sameMark,
  sameMarks,
  serializeMarkKey,
  type TableAttrs,
  type TableCellAttrs,
  type TableCellNode,
  type TableRowAttrs,
  type TableRowNode,
} from "../l0-model/index.ts";
import { replaceDoc, type Slice, sliceDoc } from "./slice-replace.ts";
import { type Mapping, StepMap } from "./step-map.ts";

export interface KernelDocState {
  readonly doc: DocumentNode;
  readonly annotations: AnnotationTable;
}

export interface ReplaceStep {
  readonly kind: "replace";
  readonly from: number;
  readonly to: number;
  readonly slice: Slice;
  readonly preferSliceAttrsOnJoin?: boolean;
}

export type AnyContainerAttrs =
  DocumentAttrs | ParagraphAttrs | TableAttrs | TableRowAttrs | TableCellAttrs | SectionBreakAttrs;

export interface AttrStep {
  readonly kind: "attr";
  /** `pos === -1` targets root `DocumentNode.attrs`; `pos >= 0` targets a non-inline block opening at `pos`. */
  readonly pos: number;
  readonly attrs: AnyContainerAttrs;
}

export interface MarkStep {
  readonly kind: "mark";
  readonly op: "add" | "remove";
  readonly from: number;
  readonly to: number;
  readonly mark: Mark;
}

export interface AnnotationStep {
  readonly kind: "annotation";
  readonly action: "upsert" | "remove";
  readonly entry: AnnotationEntry;
}

/**
 * The Hourglass Waist (L5): ALL 300+ upper commands must compile down to these 4 closed atomic
 * steps. Undo, OT Rebase, Selection Mapping, and Incremental Layout consume ONLY `Step` + `StepMap`.
 */
export type Step = ReplaceStep | AttrStep | MarkStep | AnnotationStep;

/** Canonical single-line human-readable summary of an atomic L5 Step. */
export function formatStepSummary(step: Step): string {
  if (step.kind === "replace") {
    return `Replace(${step.from}..${step.to}, slice=${step.slice.size})`;
  }
  if (step.kind === "attr") {
    return `Attr(pos=${step.pos})`;
  }
  if (step.kind === "mark") {
    return `Mark(${step.op} ${serializeMarkKey(step.mark)} ${step.from}..${step.to})`;
  }
  return `Annotation(${step.action} ${step.entry.kind}:${step.entry.id} [${step.entry.start}..${step.entry.end}])`;
}

export function getStepMap(step: Step): StepMap {
  if (step.kind === "replace") {
    if (step.from === step.to && step.slice.size === 0) return StepMap.EMPTY;
    return new StepMap([[step.from, step.to - step.from, step.slice.size]]);
  }
  return StepMap.EMPTY;
}

function updateAttrsAtPos(
  doc: DocumentNode,
  targetPos: number,
  nextAttrs: AnyContainerAttrs,
): { doc: DocumentNode; prevAttrs: AnyContainerAttrs } {
  if (targetPos === -1) {
    return {
      doc: { ...doc, attrs: nextAttrs as DocumentAttrs },
      prevAttrs: doc.attrs,
    };
  }

  let capturedPrev: AnyContainerAttrs | null = null;

  const walk = (container: ContainerNode, contentStart: number): ContainerNode => {
    let cursor = 0;
    let changed = false;
    const nextChildren: AnyDocNode[] = [];

    for (const child of container.children) {
      const size = nodeSize(child);
      const childOpenPos = contentStart + cursor;
      const behavior = getElementBehavior(child.kind);
      if (childOpenPos === targetPos && !behavior.isInline) {
        capturedPrev = (child as { readonly attrs: AnyContainerAttrs }).attrs;
        changed = true;
        nextChildren.push({ ...child, attrs: nextAttrs } as AnyDocNode);
      } else if (
        behavior.isContainer &&
        targetPos > childOpenPos &&
        targetPos < childOpenPos + size - 1
      ) {
        const updatedSub = walk(child as ContainerNode, childOpenPos + 1);
        if (updatedSub !== child) changed = true;
        nextChildren.push(updatedSub);
      } else {
        nextChildren.push(child);
      }
      cursor += size;
    }

    if (!changed) return container;
    return { ...container, children: nextChildren } as ContainerNode;
  };

  const nextDoc = walk(doc, 0) as DocumentNode;
  if (!capturedPrev) {
    throw new RangeError(`AttrStep target container not found at opening token pos ${targetPos}.`);
  }
  return { doc: nextDoc, prevAttrs: capturedPrev };
}

function applyMarkToRange(
  doc: DocumentNode,
  from: number,
  to: number,
  mark: Mark,
  op: "add" | "remove",
): DocumentNode {
  if (from >= to) return doc;

  const normalizedMark = normalizeMark(mark);
  const mutateMarks = (existing: readonly Mark[]): readonly Mark[] =>
    op === "add" ? addMark(existing, normalizedMark) : removeMark(existing, normalizedMark);

  const walk = (container: ContainerNode, contentStart: number): ContainerNode => {
    const cEnd = contentStart + contentSize(container);
    if (cEnd <= from || contentStart >= to) return container;

    if (container.kind === "paragraph") {
      let cursor = 0;
      let changed = false;
      const nextInlines: InlineNode[] = [];

      for (const child of container.children) {
        const size = nodeSize(child);
        const s = contentStart + cursor;
        const e = s + size;
        cursor += size;

        if (e <= from || s >= to) {
          nextInlines.push(child);
          continue;
        }

        if (child.kind === "text") {
          const cutStart = Math.max(0, from - s);
          const cutEnd = Math.min(size, to - s);
          const updatedMarks = mutateMarks(child.marks);
          if (sameMarks(updatedMarks, child.marks)) {
            nextInlines.push(child);
            continue;
          }
          changed = true;
          if (cutStart > 0) {
            nextInlines.push(
              createText(child.text.slice(0, cutStart), child.marks, `${child.id}_l`),
            );
          }
          nextInlines.push(createText(child.text.slice(cutStart, cutEnd), updatedMarks, child.id));
          if (cutEnd < size) {
            nextInlines.push(createText(child.text.slice(cutEnd), child.marks, `${child.id}_r`));
          }
        } else {
          const updatedMarks = mutateMarks(child.marks);
          if (sameMarks(updatedMarks, child.marks)) {
            nextInlines.push(child);
            continue;
          }
          changed = true;
          nextInlines.push({ ...child, marks: updatedMarks });
        }
      }

      if (!changed) return container;
      return {
        ...container,
        children: normalizeInlineChildren(nextInlines),
      } as ParagraphNode;
    }

    let cursor = 0;
    let changed = false;
    const nextBlocks: AnyDocNode[] = [];
    for (const child of container.children) {
      const size = nodeSize(child);
      if (getElementBehavior(child.kind).isContainer) {
        const updated = walk(child as ContainerNode, contentStart + cursor + 1);
        if (updated !== child) changed = true;
        nextBlocks.push(updated);
      } else {
        nextBlocks.push(child);
      }
      cursor += size;
    }
    if (!changed) return container;
    if (container.kind === "document") {
      return { ...container, children: nextBlocks as readonly BlockNode[] };
    }
    if (container.kind === "table") {
      return { ...container, children: nextBlocks as readonly TableRowNode[] };
    }
    if (container.kind === "table_row") {
      return { ...container, children: nextBlocks as readonly TableCellNode[] };
    }
    return { ...container, children: nextBlocks as readonly BlockNode[] };
  };

  return walk(doc, 0) as DocumentNode;
}

function mapAnnotationsThroughStepMap(
  annotations: AnnotationTable,
  stepMap: StepMap,
): AnnotationTable {
  if (stepMap.isEmpty() || annotations.length === 0) return annotations;
  let changed = false;
  const next: AnnotationEntry[] = [];
  for (const ann of annotations) {
    const nextStart = stepMap.map(ann.start, ann.startAssoc);
    const nextEnd = Math.max(nextStart, stepMap.map(ann.end, ann.endAssoc));
    if (nextStart !== ann.start || nextEnd !== ann.end) {
      changed = true;
      next.push({ ...ann, start: nextStart, end: nextEnd });
    } else {
      next.push(ann);
    }
  }
  return changed ? next : annotations;
}

/**
 * Pure deterministic L5 step application (`apply(state, step) -> newState`).
 * Preserves `===` reference identity whenever a subtree or annotation table is unchanged.
 */
export function applyStep(state: KernelDocState, step: Step): KernelDocState {
  if (step.kind === "replace") {
    const nextDoc = replaceDoc(
      state.doc,
      step.from,
      step.to,
      step.slice,
      step.preferSliceAttrsOnJoin ?? false,
    );
    const map = getStepMap(step);
    const nextAnnotations = mapAnnotationsThroughStepMap(state.annotations, map);
    if (nextDoc === state.doc && nextAnnotations === state.annotations) return state;
    return { doc: nextDoc, annotations: nextAnnotations };
  }

  if (step.kind === "attr") {
    const { doc: nextDoc } = updateAttrsAtPos(state.doc, step.pos, step.attrs);
    return { doc: nextDoc, annotations: state.annotations };
  }

  if (step.kind === "mark") {
    const nextDoc = applyMarkToRange(state.doc, step.from, step.to, step.mark, step.op);
    if (nextDoc === state.doc) return state;
    return { doc: nextDoc, annotations: state.annotations };
  }

  // AnnotationStep
  if (step.action === "remove") {
    const filtered = state.annotations.filter((a) => a.id !== step.entry.id);
    if (filtered.length === state.annotations.length) return state;
    return { doc: state.doc, annotations: filtered };
  }
  const idx = state.annotations.findIndex((a) => a.id === step.entry.id);
  const nextAnn = state.annotations.slice();
  if (idx === -1) nextAnn.push(step.entry);
  else nextAnn[idx] = step.entry;
  return { doc: state.doc, annotations: nextAnn };
}

/**
 * Produces the exact algebraic inverse `Step[]` such that applying `invertStep(oldState, step)`
 * onto `applyStep(oldState, step)` restores `oldState`!
 * Note: MarkStep over a partially formatted range may decompose into precise sub-range restores,
 * or for ReplaceStep / AttrStep / AnnotationStep produces 1 exact inverse step.
 */
export function invertStep(oldState: KernelDocState, step: Step): readonly Step[] {
  if (step.kind === "replace") {
    const $from = resolvePos(oldState.doc, step.from);
    const stepTargetDepth =
      step.slice.content.length === 0 ? undefined : Math.max(0, $from.depth - step.slice.openStart);
    const cut = sliceDoc(oldState.doc, step.from, step.to, stepTargetDepth);
    const invSteps: Step[] = [
      {
        kind: "replace",
        from: step.from,
        to: step.from + step.slice.size,
        slice: cut,
        preferSliceAttrsOnJoin: true,
      },
    ];
    // Restore exact pre-step coordinates of any annotations whose endpoints collapsed inside `[from, to]`
    if (step.to > step.from) {
      for (const ann of oldState.annotations) {
        if (
          (ann.start >= step.from && ann.start <= step.to) ||
          (ann.end >= step.from && ann.end <= step.to)
        ) {
          invSteps.push({ kind: "annotation", action: "upsert", entry: ann });
        }
      }
    }
    return invSteps;
  }

  if (step.kind === "attr") {
    const { prevAttrs } = updateAttrsAtPos(oldState.doc, step.pos, step.attrs);
    return [{ kind: "attr", pos: step.pos, attrs: prevAttrs }];
  }

  if (step.kind === "mark") {
    // Record exact previous mark values (including structured attrs) across `[from, to]` so partial
    // and overwritten parameterized mark ranges invert cleanly.
    const stepMark = normalizeMark(step.mark);
    const targetType = getMarkType(stepMark);
    const spans: Step[] = [];
    const walk = (container: ContainerNode, contentStart: number): void => {
      let cursor = 0;
      for (const child of container.children) {
        const size = nodeSize(child);
        const s = contentStart + cursor;
        const e = s + size;
        cursor += size;
        if (e <= step.from || s >= step.to) continue;
        const behavior = getElementBehavior(child.kind);
        if (behavior.isContainer) {
          walk(child as ContainerNode, s + 1);
        } else if (behavior.isInline) {
          const inlineChild = child as InlineNode;
          const segStart = Math.max(step.from, s);
          const segEnd = Math.min(step.to, e);
          const prevMark = findMarkByType(inlineChild.marks, targetType);
          if (step.op === "add") {
            if (prevMark === undefined) {
              spans.push({
                kind: "mark",
                op: "remove",
                from: segStart,
                to: segEnd,
                mark: stepMark,
              });
            } else if (!sameMark(prevMark, stepMark)) {
              spans.push({
                kind: "mark",
                op: "add",
                from: segStart,
                to: segEnd,
                mark: prevMark,
              });
            }
          } else if (prevMark !== undefined) {
            const nextMarks = removeMark(inlineChild.marks, stepMark);
            if (!sameMarks(nextMarks, inlineChild.marks)) {
              spans.push({
                kind: "mark",
                op: "add",
                from: segStart,
                to: segEnd,
                mark: prevMark,
              });
            }
          }
        }
      }
    };
    walk(oldState.doc, 0);
    return spans;
  }

  // AnnotationStep
  const prev = oldState.annotations.find((a) => a.id === step.entry.id);
  if (!prev) {
    return step.action === "upsert"
      ? [{ kind: "annotation", action: "remove", entry: step.entry }]
      : [];
  }
  return [{ kind: "annotation", action: "upsert", entry: prev }];
}

/**
 * Rebases an atomic `step` across a concurrent `overMapping` (L7 OT & L6 selective undo).
 * Returns `null` if the step's structural target was deleted or conflicts incompatibly,
 * acting as the L7 Structural Safety Gate (preventing AST corruption).
 */
export function rebaseStep(
  step: Step,
  overMapping: Mapping,
  targetDoc?: DocumentNode,
): Step | null {
  if (step.kind === "replace") {
    const isStructuralSplitOrJoin = step.slice.openStart > 0 || step.slice.openEnd > 0;
    const isPureInsertion = step.from === step.to;

    const fromRes = overMapping.mapResult(step.from, 1);
    const toRes = isPureInsertion ? fromRes : overMapping.mapResult(step.to, -1);

    if (!isPureInsertion && step.slice.isEmpty() && fromRes.pos >= toRes.pos) {
      // Deletion already subsumed by concurrent deletion
      return null;
    }
    if (isStructuralSplitOrJoin && (fromRes.deleted || toRes.deleted)) {
      // Structural split/join inside a deleted region: drop safely rather than corrupting tree
      return null;
    }

    const nextFrom = isPureInsertion ? fromRes.pos : Math.min(fromRes.pos, toRes.pos);
    const nextTo = isPureInsertion ? fromRes.pos : Math.max(fromRes.pos, toRes.pos);

    if (targetDoc) {
      const max = contentSize(targetDoc);
      if (nextFrom < 0 || nextTo > max) return null;
      const $f = resolvePos(targetDoc, nextFrom);
      const $t = resolvePos(targetDoc, nextTo);

      let sharedDepth = 0;
      const minDepth = Math.min($f.depth, $t.depth);
      while (
        sharedDepth < minDepth &&
        $f.path[sharedDepth + 1]!.node === $t.path[sharedDepth + 1]!.node
      ) {
        sharedDepth += 1;
      }

      if (step.slice.content.length === 0) {
        // Empty slice requires balanced open depths and matching container kinds down from sharedDepth
        if ($f.depth !== $t.depth) return null;
        for (let d = sharedDepth + 1; d <= $f.depth; d += 1) {
          if ($f.path[d]!.node.kind !== $t.path[d]!.node.kind) return null;
        }
      } else {
        const targetDepth = $f.depth - step.slice.openStart;
        if (targetDepth < 0 || targetDepth > sharedDepth) return null;
        if ($t.depth - step.slice.openEnd !== targetDepth) return null;
        // Ensure leftmost/rightmost open slice wrapper kinds match target ancestors
        const firstSliceNode = step.slice.content[0]!;
        const lastSliceNode = step.slice.content[step.slice.content.length - 1]!;
        if (
          step.slice.openStart > 0 &&
          $f.path[targetDepth + 1]?.node.kind !== firstSliceNode.kind
        ) {
          return null;
        }
        if (step.slice.openEnd > 0 && $t.path[targetDepth + 1]?.node.kind !== lastSliceNode.kind) {
          return null;
        }
      }
    }

    return {
      ...step,
      from: nextFrom,
      to: nextTo,
    };
  }

  if (step.kind === "attr") {
    if (step.pos === -1) return step;
    const res = overMapping.mapResult(step.pos, 1);
    if (res.deleted) return null;
    if (targetDoc) {
      const max = contentSize(targetDoc);
      if (res.pos < 0 || res.pos >= max) return null;
      const $p = resolvePos(targetDoc, res.pos);
      if (!$p.nodeAfter || getElementBehavior($p.nodeAfter.kind).isInline) return null;
    }
    return { ...step, pos: res.pos };
  }

  if (step.kind === "mark") {
    const nextFrom = overMapping.map(step.from, 1);
    const nextTo = overMapping.map(step.to, -1);
    if (nextFrom >= nextTo) return null;
    return { ...step, from: nextFrom, to: nextTo, mark: normalizeMark(step.mark) };
  }

  // AnnotationStep
  if (step.action === "remove") return step;
  const nextStart = overMapping.map(step.entry.start, step.entry.startAssoc);
  const nextEnd = Math.max(nextStart, overMapping.map(step.entry.end, step.entry.endAssoc));
  return {
    ...step,
    entry: { ...step.entry, start: nextStart, end: nextEnd },
  };
}

export interface DocumentGovernanceFlags {
  readonly readOnly?: boolean;
  readonly trackRevisions?: boolean;
}

function patchRootGovernanceFlagsInSteps(
  steps: readonly Step[],
  flags: DocumentGovernanceFlags,
): readonly Step[] {
  let changed = false;
  const next = steps.map((step) => {
    if (step.kind !== "attr" || step.pos !== -1) return step;
    changed = true;
    return {
      ...step,
      attrs: {
        ...step.attrs,
        ...(flags.readOnly !== undefined ? { readOnly: flags.readOnly } : {}),
        ...(flags.trackRevisions !== undefined ? { trackRevisions: flags.trackRevisions } : {}),
      },
    };
  });
  return changed ? next : steps;
}

/**
 * Patches `readOnly` / `trackRevisions` governance flags on root `AttrStep(pos === -1)` entries
 * inside history items or time-travel frames so replaying them never reverts live document flags.
 */
export function patchRootGovernanceFlagsInStepPairs<
  T extends { readonly forwardSteps: readonly Step[]; readonly inverseSteps: readonly Step[] },
>(items: readonly T[], flags: DocumentGovernanceFlags): readonly T[] {
  if (flags.readOnly === undefined && flags.trackRevisions === undefined) return items;
  let anyChanged = false;
  const next = items.map((item) => {
    const forwardSteps = patchRootGovernanceFlagsInSteps(item.forwardSteps, flags);
    const inverseSteps = patchRootGovernanceFlagsInSteps(item.inverseSteps, flags);
    if (forwardSteps === item.forwardSteps && inverseSteps === item.inverseSteps) return item;
    anyChanged = true;
    return { ...item, forwardSteps, inverseSteps };
  });
  return anyChanged ? next : items;
}
