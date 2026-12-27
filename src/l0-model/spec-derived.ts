import elementSpecJson from "../../spec/element-behaviors.json" with { type: "json" };
import type { AnyDocNode } from "./types.ts";

export type ElementKind = AnyDocNode["kind"];

export interface ElementBehaviorRecord {
  readonly role: string;
  readonly isContainer: boolean;
  readonly isInline: boolean;
  readonly tokenAccounting: string;
  readonly minChildren: number;
  readonly allowedChildren: readonly string[];
  readonly layoutFeedback: boolean;
  readonly zeroWidth: boolean;
  readonly caretStop: boolean;
  readonly twoStepDelete: boolean;
  readonly soleRangeFormsNodeSelection: boolean;
  readonly emptyLeafOccupiesPosition?: boolean;
  readonly pointerHitSnap?: string;
}

const REGISTRY = elementSpecJson.elements as Readonly<Record<ElementKind, ElementBehaviorRecord>>;

/** Single source lookup derived from `spec/element-behaviors.json`. */
export function getElementBehavior(kind: ElementKind): ElementBehaviorRecord {
  const rec = REGISTRY[kind];
  if (!rec) {
    throw new Error(`Unknown element kind '${kind}' missing from spec/element-behaviors.json`);
  }
  return rec;
}

export function isContainerKind(kind: ElementKind): boolean {
  return getElementBehavior(kind).isContainer;
}

export function isInlineKind(kind: ElementKind): boolean {
  return getElementBehavior(kind).isInline;
}

export function isDynamicLayoutFeedbackKind(kind: ElementKind): boolean {
  return getElementBehavior(kind).layoutFeedback;
}

export function isZeroWidthMarkerKind(kind: ElementKind): boolean {
  return getElementBehavior(kind).zeroWidth;
}

export function isTwoStepDeleteKind(kind: ElementKind): boolean {
  return getElementBehavior(kind).twoStepDelete;
}

export function isSoleObjectSelectionKind(kind: ElementKind): boolean {
  return getElementBehavior(kind).soleRangeFormsNodeSelection;
}

export function isAllowedChildKind(parentKind: ElementKind, childKind: ElementKind): boolean {
  return getElementBehavior(parentKind).allowedChildren.includes(childKind);
}
