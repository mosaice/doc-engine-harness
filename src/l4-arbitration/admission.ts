import commandsSpecJson from "../../spec/commands-and-denials.json" with { type: "json" };
import type { AnnotationTable, DocumentNode } from "../l0-model/index.ts";
import {
  type CanonicalSelection,
  findAncestorOfKind,
  inspectMixedTableSelection,
} from "../l2-selection/index.ts";

export type KnownCommandId = keyof typeof commandsSpecJson.commands;
export type KnownDenialCode = keyof typeof commandsSpecJson.denialCodes;

export interface EngineStateSnapshot {
  readonly revision: number;
  readonly doc: DocumentNode;
  readonly annotations: AnnotationTable;
  readonly selection: CanonicalSelection;
}

export type AdmissionResult =
  { readonly allowed: true } | { readonly allowed: false; readonly denialCode: KnownDenialCode };

/**
 * Single authoritative capability admission check (L4).
 * Driven declaratively by `spec/commands-and-denials.json` (`disallowedInTrackChanges`,
 * `blockedOnForwardMixedTable`) and consumed identically by `evaluateCommandStates` and `executeCommand`.
 */
export function evaluateCommandAdmission(
  state: EngineStateSnapshot,
  commandId: KnownCommandId,
): AdmissionResult {
  const { doc, selection } = state;
  const cmdSpec = commandsSpecJson.commands[commandId];

  if (doc.attrs.readOnly) {
    return { allowed: false, denialCode: "READ_ONLY_DOCUMENT" };
  }

  if (doc.attrs.trackRevisions && cmdSpec.disallowedInTrackChanges) {
    return { allowed: false, denialCode: "REVISION_STRUCTURAL_UNSUPPORTED" };
  }

  if (commandId === "insert_section_break") {
    const inCellFrom = findAncestorOfKind(doc, selection.from, "table_cell");
    const inCellTo = findAncestorOfKind(doc, selection.to, "table_cell");
    if (selection.kind === "cell" || inCellFrom || inCellTo) {
      return { allowed: false, denialCode: "SECTION_BREAK_INSIDE_TABLE_FORBIDDEN" };
    }
  }

  if (commandId === "delete_table_row") {
    const inRow = findAncestorOfKind(doc, selection.from, "table_row");
    if (!inRow) {
      return { allowed: false, denialCode: "NO_TABLE_IN_CONTEXT" };
    }
  }

  if (commandId === "clear_table_cells") {
    if (selection.kind !== "cell" && !findAncestorOfKind(doc, selection.from, "table_cell")) {
      return { allowed: false, denialCode: "NO_TABLE_IN_CONTEXT" };
    }
  }

  // Domain 03 §2.3 Word Exception #2: forward selection from paragraph start into partial table rows
  if (cmdSpec.blockedOnForwardMixedTable && selection.kind === "text" && !selection.empty) {
    const mixed = inspectMixedTableSelection(doc, selection.anchor, selection.head);
    if (
      mixed &&
      mixed.direction === "forward_into_table" &&
      mixed.anchorAtParagraphStart &&
      !mixed.coversEntireTable
    ) {
      return { allowed: false, denialCode: "MIXED_FORWARD_TABLE_ROW_REJECTED" };
    }
  }

  return { allowed: true };
}
