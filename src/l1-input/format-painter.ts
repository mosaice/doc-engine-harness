export type FormatPainterMode = "inactive" | "single" | "continuous";

export type FormatPainterEvent =
  | "toolbar_single_click"
  | "toolbar_double_click"
  | "escape_key"
  | "undo_or_external_command"
  | "valid_target_landing"
  | "blank_area_click"
  | "lost_pointer_capture_buttons_released"
  | "navigation_or_scroll";

export interface FormatPainterTransition {
  readonly nextMode: FormatPainterMode;
  readonly applyFormatting: boolean;
  /** Closing Format Painter is ALWAYS a clean terminal state (`ok`), never an error toast! (Case #15) */
  readonly outcomeStatus: "ok";
}

/**
 * Single Declarative Statechart for Format Painter (`Domain 09 §2.2 & Case #15`).
 * Eliminates scattered input-source early returns, `not-connected` false cancellation errors,
 * and `claim -> lostpointercapture -> pointerup` async browser pointer races.
 */
const TRANSITION_TABLE: Readonly<
  Record<FormatPainterMode, Readonly<Record<FormatPainterEvent, FormatPainterTransition>>>
> = {
  inactive: {
    toolbar_single_click: { nextMode: "single", applyFormatting: false, outcomeStatus: "ok" },
    toolbar_double_click: { nextMode: "continuous", applyFormatting: false, outcomeStatus: "ok" },
    escape_key: { nextMode: "inactive", applyFormatting: false, outcomeStatus: "ok" },
    undo_or_external_command: { nextMode: "inactive", applyFormatting: false, outcomeStatus: "ok" },
    valid_target_landing: { nextMode: "inactive", applyFormatting: false, outcomeStatus: "ok" },
    blank_area_click: { nextMode: "inactive", applyFormatting: false, outcomeStatus: "ok" },
    lost_pointer_capture_buttons_released: {
      nextMode: "inactive",
      applyFormatting: false,
      outcomeStatus: "ok",
    },
    navigation_or_scroll: { nextMode: "inactive", applyFormatting: false, outcomeStatus: "ok" },
  },
  single: {
    toolbar_single_click: { nextMode: "inactive", applyFormatting: false, outcomeStatus: "ok" },
    toolbar_double_click: { nextMode: "continuous", applyFormatting: false, outcomeStatus: "ok" },
    escape_key: { nextMode: "inactive", applyFormatting: false, outcomeStatus: "ok" },
    undo_or_external_command: { nextMode: "inactive", applyFormatting: false, outcomeStatus: "ok" },
    valid_target_landing: { nextMode: "inactive", applyFormatting: true, outcomeStatus: "ok" },
    blank_area_click: { nextMode: "single", applyFormatting: false, outcomeStatus: "ok" },
    lost_pointer_capture_buttons_released: {
      nextMode: "inactive",
      applyFormatting: false,
      outcomeStatus: "ok",
    },
    navigation_or_scroll: { nextMode: "single", applyFormatting: false, outcomeStatus: "ok" },
  },
  continuous: {
    toolbar_single_click: { nextMode: "inactive", applyFormatting: false, outcomeStatus: "ok" },
    toolbar_double_click: { nextMode: "inactive", applyFormatting: false, outcomeStatus: "ok" },
    escape_key: { nextMode: "inactive", applyFormatting: false, outcomeStatus: "ok" },
    undo_or_external_command: { nextMode: "inactive", applyFormatting: false, outcomeStatus: "ok" },
    valid_target_landing: { nextMode: "continuous", applyFormatting: true, outcomeStatus: "ok" },
    blank_area_click: { nextMode: "continuous", applyFormatting: false, outcomeStatus: "ok" },
    lost_pointer_capture_buttons_released: {
      nextMode: "continuous",
      applyFormatting: false,
      outcomeStatus: "ok",
    },
    navigation_or_scroll: { nextMode: "continuous", applyFormatting: false, outcomeStatus: "ok" },
  },
};

export function stepFormatPainterStatechart(
  currentMode: FormatPainterMode,
  event: FormatPainterEvent,
): FormatPainterTransition {
  return TRANSITION_TABLE[currentMode][event];
}
