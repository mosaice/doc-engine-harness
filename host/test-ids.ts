/**
 * Frozen canonical test IDs shared across Tracks 5A (host/), 5B (workbench/), and 5C (e2e/).
 * Do NOT rename or remove existing IDs during Round 2 parallel development.
 */
export const TEST_IDS = {
  // App shell & mode switch
  appShell: "app-shell",
  modeSwitchEditor: "mode-switch-editor",
  modeSwitchArchLab: "mode-switch-arch-lab",
  archViewXray: "arch-view-xray",
  archViewDualOt: "arch-view-dual-ot",

  // Top bar & file IO
  btnNewBlank: "btn-new-blank",
  templateSelect: "template-select",
  btnOpenDocJson: "btn-open-doc-json",
  btnSaveDocJson: "btn-save-doc-json",
  btnImportMd: "btn-import-md",
  btnExportMd: "btn-export-md",
  btnClearDraft: "btn-clear-draft",
  fileInputDocJson: "file-input-doc-json",
  fileInputMd: "file-input-md",
  syncStatusPill: "sync-status-pill",
  btnToggleAnnotations: "btn-toggle-annotations",

  // Bilingual switch, onboarding & help/verification guide (additive)
  langSwitch: "lang-switch",
  btnLangZh: "btn-lang-zh",
  btnLangEn: "btn-lang-en",
  btnHelpGuide: "btn-help-guide",
  helpGuideModal: "help-guide-modal",
  helpGuideClose: "help-guide-close",
  onboardingHint: "onboarding-hint",
  onboardingDismiss: "onboarding-dismiss",
  toolbarJumpLab: "toolbar-jump-lab",
  hoverTooltip: "hover-tooltip",
  helpSectionIntro: "help-section-intro",
  helpSectionSteps: "help-section-steps",
  helpSectionCapabilities: "help-section-capabilities",
  helpSectionShortcuts: "help-section-shortcuts",
  helpSectionVerification: "help-section-verification",
  hiddenTextarea: "hidden-textarea",

  // Toolbar & subflow/float chrome
  editorToolbar: "editor-toolbar",
  textColorTrigger: "toolbar-btn-text_color",
  textColorPopover: "text-color-popover",
  textColorClear: "text-color-clear",
  subflowBanner: "subflow-banner",
  zoneIndicator: "zone-indicator",
  btnInheritPrev: "btn-inherit-prev",
  btnExitSubflow: "btn-exit-subflow",
  caretStatus: "caret-status",
  floatSelectionHud: "float-selection-hud",

  // Stage & pages
  editorStage: "editor-stage",
  pageStack: "page-stack",

  // Annotations
  inlineAnnotationBar: "inline-annotation-bar",
  inlineAnnotationInput: "inline-annotation-input",
  inlineAnnotationConfirm: "inline-annotation-confirm",
  inlineAnnotationCancel: "inline-annotation-cancel",
  annotationsPanel: "annotations-panel",
  annotationsList: "annotations-list",

  // Architecture Lab (Docked X-Ray)
  xrayPanel: "xray-panel",
  xrayHeatmapStrip: "xray-heatmap-strip",
  xrayWaistInspector: "xray-waist-inspector",
  xraySealSummary: "xray-seal-summary",
  timeTravelSlider: "time-travel-slider",
  timeTravelPrev: "time-travel-prev",
  timeTravelNext: "time-travel-next",
  timeTravelReturnLive: "time-travel-return-live",
  timeTravelReadout: "time-travel-readout",
  timeTravelReadOnlyBanner: "time-travel-read-only-banner",

  // Architecture Lab (Dual-Canvas OT Lab)
  otLabContainer: "ot-lab-container",
  otLabPreset1: "ot-lab-preset-1",
  otLabPreset2: "ot-lab-preset-2",
  otLabPeerAMount: "ot-lab-peer-a-mount",
  otLabPeerBMount: "ot-lab-peer-b-mount",
  otLabFlightQueue: "ot-lab-flight-queue",
  otLabDeliverOutOfOrder: "ot-lab-deliver-out-of-order",
  otLabFlushAll: "ot-lab-flush-all",
  otLabUndoPeerA: "ot-lab-undo-peer-a",
  otLabUndoPeerB: "ot-lab-undo-peer-b",
  otLabConvergenceBadge: "ot-lab-convergence-badge",
  otLabRebaseDiffList: "ot-lab-rebase-diff-list",
} as const;

export type TestIdKey = keyof typeof TEST_IDS;
export type TestIdValue = (typeof TEST_IDS)[TestIdKey];

export function toolbarBtnTestId(cmdId: string): string {
  return `toolbar-btn-${cmdId}`;
}

export function textColorSwatchTestId(colorId: string): string {
  return `text-color-swatch-${colorId}`;
}

export function pageFrameTestId(pageIndex: number): string {
  return `page-frame-${pageIndex}`;
}

export function heatmapCellTestId(pageIndex: number): string {
  return `heatmap-cell-${pageIndex}`;
}

export function toolbarGroupTestId(groupId: string): string {
  return `toolbar-group-${groupId}`;
}

export function overlayToggleTestId(key: string): string {
  return `overlay-toggle-${key}`;
}

export function annotationCardTestId(id: string): string {
  return `annotation-card-${id}`;
}
