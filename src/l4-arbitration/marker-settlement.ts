import markerPolicyJson from "../../spec/marker-settlement.json" with { type: "json" };
import {
  type AnnotationEntry,
  type AnnotationTable,
  collectCommentRefPositions,
  contentSize,
  createParagraph,
  type DocumentNode,
  resolvePos,
  type TableCellNode,
} from "../l0-model/index.ts";
import { getStepMap, Mapping, Slice, type Step } from "../l5-step/index.ts";

export interface MarkerSettlementContext {
  readonly beforeDoc: DocumentNode;
  readonly beforeAnnotations: AnnotationTable;
  readonly afterDoc: DocumentNode;
  readonly afterAnnotations: AnnotationTable;
  readonly draftSteps: readonly Step[];
  readonly draftMapping: Mapping;
  readonly isFindReplace?: boolean;
}

/**
 * Pure L4 zero-width marker settlement (`settleRemovalMarkers`, Domain 03 §2.1 & Case #04).
 * Driven declaratively by `spec/marker-settlement.json`:
 * - Bookmarks: full range deleted -> remove; partial -> shrink; empty point bookmark -> ONLY
 *   removed when at document start (`pos <= 1`), retained at interior paragraph boundaries!
 * - Comments: sole life-or-death criterion is whether `comment_ref` token survived in `afterDoc`!
 */
export function settleRemovalMarkers(ctx: MarkerSettlementContext): readonly Step[] {
  const destructiveRanges: Array<{ from: number; to: number; replacementSize: number }> = [];
  let prefixMapping = new Mapping();

  for (const step of ctx.draftSteps) {
    if (step.kind === "replace" && step.to > step.from) {
      const prefixInverse = prefixMapping.invert();
      const oldFrom = prefixInverse.map(step.from, -1);
      const oldTo = prefixInverse.map(step.to, 1);
      destructiveRanges.push({
        from: Math.min(oldFrom, oldTo),
        to: Math.max(oldFrom, oldTo),
        replacementSize: step.slice.size,
      });
    }
    prefixMapping = prefixMapping.appendMap(getStepMap(step));
  }

  const survivingCommentRefs = collectCommentRefPositions(ctx.afterDoc);
  const maxAfterPos = contentSize(ctx.afterDoc);
  const fixupSteps: Step[] = [];

  for (const oldAnn of ctx.beforeAnnotations) {
    const currentAnn = ctx.afterAnnotations.find((a) => a.id === oldAnn.id);

    if (oldAnn.kind === "comment") {
      if (markerPolicyJson.comment.survivalCriterion === "comment_ref_token_survives_in_doc") {
        const refPos = survivingCommentRefs.get(oldAnn.id);
        if (refPos === undefined) {
          if (currentAnn) {
            fixupSteps.push({ kind: "annotation", action: "remove", entry: currentAnn });
          }
        } else if (currentAnn) {
          const clampedStart = Math.max(0, Math.min(maxAfterPos, currentAnn.start));
          const clampedEnd = Math.max(clampedStart, Math.min(maxAfterPos, currentAnn.end));
          if (clampedStart !== currentAnn.start || clampedEnd !== currentAnn.end) {
            fixupSteps.push({
              kind: "annotation",
              action: "upsert",
              entry: { ...currentAnn, start: clampedStart, end: clampedEnd },
            });
          }
        }
      }
      continue;
    }

    // Bookmark settlement
    if (!currentAnn) continue;
    const isPoint = oldAnn.start === oldAnn.end;

    let shouldRemove = false;
    let clampBeforeReplacementAt: number | null = null;

    for (const del of destructiveRanges) {
      if (!isPoint) {
        if (del.from <= oldAnn.start && oldAnn.end <= del.to) {
          if (markerPolicyJson.bookmark.nonEmptyRangeFullyCovered === "remove") {
            shouldRemove = true;
            break;
          }
        } else if (
          ctx.isFindReplace &&
          !markerPolicyJson.bookmark.findReplaceWholeRangeExpand &&
          oldAnn.end > del.from &&
          oldAnn.end <= del.to &&
          oldAnn.start < del.from
        ) {
          // Domain 03 §2.1: Find-and-replace does not expand surviving bookmark over replacement text
          clampBeforeReplacementAt = ctx.draftMapping.map(del.from, -1);
        }
      } else {
        // Point bookmark (`start === end`)
        const p = oldAnn.start;
        if (del.from < p && p < del.to) {
          if (markerPolicyJson.bookmark.pointStrictlyInsideRemovedRange === "remove") {
            shouldRemove = true;
            break;
          }
        } else if (p <= 1 && del.from <= p && del.to > p) {
          // Word verified rule (Case #04): point bookmark at document start is deleted!
          if (markerPolicyJson.bookmark.pointAtDocStartWhenStartRemoved === "remove") {
            shouldRemove = true;
            break;
          }
        }
      }
    }

    if (shouldRemove) {
      fixupSteps.push({ kind: "annotation", action: "remove", entry: currentAnn });
    } else if (clampBeforeReplacementAt !== null) {
      const nextEnd = Math.max(currentAnn.start, clampBeforeReplacementAt);
      if (nextEnd !== currentAnn.end) {
        fixupSteps.push({
          kind: "annotation",
          action: "upsert",
          entry: { ...currentAnn, end: nextEnd },
        });
      }
    }
  }

  return fixupSteps;
}

/**
 * Compiles the standard 4-step container clearing sequence (Case #04 `compileSubtreeRemovalMarkerMoves`):
 * 1. (Optional) container attribute update
 * 2. Insert fresh empty `<p></p>` slot AFTER old children
 * 3. Relocate surviving bookmark endpoints crossing into the cleared cell to the fresh slot
 * 4. Remove old children
 * Guarantees cell never momentarily has 0 children and cross-cell bookmarks never dangle!
 */
export function buildCellClearFourStepPlan(
  doc: DocumentNode,
  annotations: AnnotationTable,
  cellOpenPos: number,
): readonly Step[] {
  const $cell = resolvePos(doc, cellOpenPos);
  if ($cell.nodeAfter?.kind !== "table_cell") {
    throw new RangeError(`Expected table_cell at ${cellOpenPos}.`);
  }
  const cell = $cell.nodeAfter as TableCellNode;
  const cellContentStart = cellOpenPos + 1;
  const oldChildrenSize = contentSize(cell);
  const cellContentEnd = cellContentStart + oldChildrenSize;

  const freshPara = createParagraph([]);
  const steps: Step[] = [];

  // Step 2 (Step 1 attr update omitted when attrs unchanged): Insert fresh empty paragraph after old children
  const insertFreshStep: Step = {
    kind: "replace",
    from: cellContentEnd,
    to: cellContentEnd,
    slice: new Slice([freshPara], 0, 0),
  };
  steps.push(insertFreshStep);
  const insertFreshMap = getStepMap(insertFreshStep);

  // Fresh paragraph's inner caret slot after Step 2 is at `cellContentEnd + 1`
  const freshInnerSlotBeforeOldRemoval = cellContentEnd + 1;

  // Step 3: Relocate cross-boundary bookmarks (spanning outside the cell into the cell) to fresh slot;
  // bookmarks strictly enclosed inside `[cellContentStart, cellContentEnd]` are removed (unless interior point bookmark at start? No, whole cell cleared removes enclosed non-empty ranges, retains cross-cell endpoints!).
  for (const ann of annotations) {
    if (ann.kind !== "bookmark") continue;
    const startInside = ann.start >= cellContentStart && ann.start <= cellContentEnd;
    const endInside = ann.end >= cellContentStart && ann.end <= cellContentEnd;

    if (startInside && endInside) {
      if (ann.start < ann.end) {
        steps.push({ kind: "annotation", action: "remove", entry: ann });
      } else {
        // Point bookmark inside non-doc-start cell: retained in fresh slot!
        const updated: AnnotationEntry = {
          ...ann,
          start: freshInnerSlotBeforeOldRemoval,
          end: freshInnerSlotBeforeOldRemoval,
        };
        steps.push({ kind: "annotation", action: "upsert", entry: updated });
      }
    } else if (startInside && !endInside) {
      steps.push({
        kind: "annotation",
        action: "upsert",
        entry: {
          ...ann,
          start: freshInnerSlotBeforeOldRemoval,
          end: insertFreshMap.map(ann.end, ann.endAssoc),
        },
      });
    } else if (!startInside && endInside) {
      steps.push({
        kind: "annotation",
        action: "upsert",
        entry: { ...ann, end: freshInnerSlotBeforeOldRemoval },
      });
    }
  }

  // Step 4: Delete old children `[cellContentStart, cellContentEnd]` (which automatically maps
  // `freshInnerSlotBeforeOldRemoval` back by `-oldChildrenSize` into `cellContentStart + 1`!)
  steps.push({
    kind: "replace",
    from: cellContentStart,
    to: cellContentEnd,
    slice: Slice.EMPTY,
  });

  return steps;
}
