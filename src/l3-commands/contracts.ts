import commandsSpecJson from "../../spec/commands-and-denials.json" with { type: "json" };

export type CommandId = keyof typeof commandsSpecJson.commands;
export type DenialCode = keyof typeof commandsSpecJson.denialCodes;

export interface CommandEvaluationItem {
  readonly id: CommandId;
  readonly label: string;
  readonly enabled: boolean;
  readonly active: boolean;
  readonly denialCode: DenialCode | null;
}

/**
 * Pure read-only CommandState projection consumed by L9 View (`ToolbarViewModel`).
 * L9 never inspects `DocumentNode`, `Selection`, or `SectionProps` directly—it renders strictly
 * from this snapshot so UI display and command execution share a single source of truth.
 */
export interface CommandStateSnapshot {
  readonly revision: number;
  readonly activeSectionOrientation: "portrait" | "landscape";
  readonly activeTextColor: string | null;
  readonly activeHeadingLevel: number;
  readonly activeParagraphAlign: "left" | "center" | "right";
  readonly activeListNumId: number | null;
  readonly selectionEmpty: boolean;
  readonly selectionSummary: string;
  readonly items: Readonly<Record<CommandId, CommandEvaluationItem>>;
}
