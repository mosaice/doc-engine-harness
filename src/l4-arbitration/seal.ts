import {
  type Brand,
  createParagraph,
  type DocumentNode,
  nodeSize,
  validateDocumentInvariants,
} from "../l0-model/index.ts";
import {
  type CanonicalSelection,
  commitSelectionWrite,
  mapSelectionThroughMapping,
  type SelectionCandidate,
} from "../l2-selection/index.ts";
import {
  applyStep,
  getStepMap,
  type KernelDocState,
  Mapping,
  Slice,
  type Step,
} from "../l5-step/index.ts";
import type { EngineStateSnapshot, KnownCommandId, KnownDenialCode } from "./admission.ts";
import { settleRemovalMarkers } from "./marker-settlement.ts";

export interface SealedTransactionPayload {
  readonly origin: "local";
  readonly commandId: KnownCommandId;
  readonly historyCoalesce: boolean;
  readonly steps: readonly Step[];
  readonly mapping: Mapping;
  readonly before: EngineStateSnapshot;
  readonly after: EngineStateSnapshot;
}

/**
 * Compile-time Branded SealedTransaction.
 * Proves that a local command draft passed through L4's bounded 3-stage post-fixer (`sealTransaction`)
 * and satisfied all L0 Schema & Annotation invariants before entering L6/L7/L8.
 */
export type SealedTransaction = Brand<SealedTransactionPayload, "SealedTransaction">;

export type SealOutcome =
  | { readonly ok: true; readonly transaction: SealedTransaction }
  | { readonly ok: false; readonly denialCode: KnownDenialCode; readonly diagnostic: string };

export interface SealDraftInput {
  readonly before: EngineStateSnapshot;
  readonly commandId: KnownCommandId;
  readonly historyCoalesce: boolean;
  readonly draftSteps: readonly Step[];
  readonly selectionAfter?: SelectionCandidate;
  readonly isFindReplace?: boolean;
}

const MAX_STRUCTURAL_PASSES = 2;

/**
 * Stage 2 Structural Post-Fix:
 * - Removes any illegal 0-row `table` created when the last row was deleted.
 * - Ensures `document` always has at least 1 block and a trailing editable paragraph after a trailing table (Domain 09 §2.3).
 */
function computeStructuralPostFixSteps(doc: DocumentNode): readonly Step[] {
  let cursor = 0;
  for (const block of doc.children) {
    const size = nodeSize(block);
    if (block.kind === "table" && block.children.length === 0) {
      return [
        {
          kind: "replace",
          from: cursor,
          to: cursor + size,
          slice: Slice.EMPTY,
        },
      ];
    }
    cursor += size;
  }

  if (doc.children.length === 0) {
    return [
      {
        kind: "replace",
        from: 0,
        to: 0,
        slice: new Slice([createParagraph([])], 0, 0),
      },
    ];
  }

  const lastBlock = doc.children[doc.children.length - 1]!;
  if (lastBlock.kind === "table") {
    return [
      {
        kind: "replace",
        from: cursor,
        to: cursor,
        slice: new Slice([createParagraph([])], 0, 0),
      },
    ];
  }

  return [];
}

/**
 * Stage 3 OOXML Section Ownership Seal (Domain 05 §2.2):
 * In OOXML, non-final section properties sit on the section-ending paragraph's `attrs.sectionProps`,
 * while the final section sits on `document.attrs.sectionProps`.
 * If the very last paragraph in the document acquired `attrs.sectionProps` (e.g., all paragraphs
 * after a section carrier were deleted), promote its `sectionProps` to `document.attrs.sectionProps`
 * and clear the redundant carrier attribute on the final paragraph so the final section contract holds!
 */
function computeSectionOwnershipSealSteps(doc: DocumentNode): readonly Step[] {
  if (doc.children.length === 0) return [];
  const lastIdx = doc.children.length - 1;
  const lastBlock = doc.children[lastIdx]!;
  if (lastBlock.kind !== "paragraph" || !lastBlock.attrs.sectionProps) {
    return [];
  }

  let openPos = 0;
  for (let i = 0; i < lastIdx; i += 1) {
    openPos += nodeSize(doc.children[i]!);
  }

  const carried = lastBlock.attrs.sectionProps;
  const { sectionProps: _removed, ...restParaAttrs } = lastBlock.attrs;

  return [
    {
      kind: "attr",
      pos: -1,
      attrs: {
        ...doc.attrs,
        sectionProps: carried,
      },
    },
    {
      kind: "attr",
      pos: openPos,
      attrs: restParaAttrs,
    },
  ];
}

/**
 * L4 Two-Phase Transaction Seal (`sealTransaction`).
 * Runs ONLY on `origin === "local"` drafts (L6 History and L7 Collab cannot even import this module!).
 * Fixed 3-stage topological pipeline with hard pass cap and Fail-Closed rollback on any invariant breach.
 */
export function sealTransaction(input: SealDraftInput): SealOutcome {
  const allSteps: Step[] = [];
  let mapping = new Mapping();
  let kernelState: KernelDocState = {
    doc: input.before.doc,
    annotations: input.before.annotations,
  };

  const pushAndApply = (step: Step): void => {
    kernelState = applyStep(kernelState, step);
    const map = getStepMap(step);
    mapping = mapping.appendMap(map);
    allSteps.push(step);
  };

  let draftMapCount = 0;

  try {
    for (const s of input.draftSteps) {
      pushAndApply(s);
    }

    const draftStepCount = allSteps.length;
    draftMapCount = mapping.maps.length;
    const draftMapping = mapping;

    // Stage 1: Zero-width marker settlement (bookmarks & comments)
    const markerSteps = settleRemovalMarkers({
      beforeDoc: input.before.doc,
      beforeAnnotations: input.before.annotations,
      afterDoc: kernelState.doc,
      afterAnnotations: kernelState.annotations,
      draftSteps: allSteps.slice(0, draftStepCount),
      draftMapping,
      ...(input.isFindReplace !== undefined ? { isFindReplace: input.isFindReplace } : {}),
    });
    for (const ms of markerSteps) {
      pushAndApply(ms);
    }

    // Stage 2: Bounded structural post-fix (0-row table removal, non-empty doc / trailing table paragraph)
    let pass = 0;
    while (pass < MAX_STRUCTURAL_PASSES) {
      const fixSteps = computeStructuralPostFixSteps(kernelState.doc);
      if (fixSteps.length === 0) break;
      for (const fs of fixSteps) {
        pushAndApply(fs);
      }
      pass += 1;
    }
    if (computeStructuralPostFixSteps(kernelState.doc).length > 0) {
      return {
        ok: false,
        denialCode: "SEAL_INVARIANT_NON_CONVERGENT",
        diagnostic: `Structural post-fixer failed to converge within ${MAX_STRUCTURAL_PASSES} passes.`,
      };
    }

    // Stage 3: OOXML section properties ownership seal
    const sectionSteps = computeSectionOwnershipSealSteps(kernelState.doc);
    for (const ss of sectionSteps) {
      pushAndApply(ss);
    }
  } catch (err) {
    return {
      ok: false,
      denialCode: "SEAL_INVARIANT_NON_CONVERGENT",
      diagnostic: err instanceof Error ? err.message : String(err),
    };
  }

  // Final Fail-Closed Invariant Gate
  const issues = validateDocumentInvariants(kernelState.doc, kernelState.annotations);
  if (issues.length > 0) {
    return {
      ok: false,
      denialCode: "SEAL_INVARIANT_NON_CONVERGENT",
      diagnostic: issues.map((i) => `${i.code}: ${i.message}`).join("; "),
    };
  }

  let nextSelection: CanonicalSelection;
  if (input.selectionAfter) {
    // If structural post-fix appended steps after the draft, map explicit candidate if needed or commit directly
    const postDraftMaps = mapping.maps.slice(draftMapCount);
    if (postDraftMaps.length === 0) {
      nextSelection = commitSelectionWrite(kernelState.doc, input.selectionAfter, "local_command");
    } else {
      const postMap = new Mapping(postDraftMaps);
      if (input.selectionAfter.kind === "text") {
        nextSelection = commitSelectionWrite(
          kernelState.doc,
          {
            ...input.selectionAfter,
            anchor: postMap.map(input.selectionAfter.anchor, 1),
            head: postMap.map(input.selectionAfter.head, 1),
          },
          "local_command",
        );
      } else {
        nextSelection = mapSelectionThroughMapping(
          kernelState.doc,
          input.before.selection,
          mapping,
        );
      }
    }
  } else {
    nextSelection = mapSelectionThroughMapping(kernelState.doc, input.before.selection, mapping);
  }

  const afterSnapshot: EngineStateSnapshot = {
    revision: input.before.revision + 1,
    doc: kernelState.doc,
    annotations: kernelState.annotations,
    selection: nextSelection,
  };

  const payload: SealedTransactionPayload = {
    origin: "local",
    commandId: input.commandId,
    historyCoalesce: input.historyCoalesce,
    steps: allSteps,
    mapping,
    before: input.before,
    after: afterSnapshot,
  };

  return {
    ok: true,
    transaction: payload as SealedTransaction,
  };
}
