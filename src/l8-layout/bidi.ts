import bidiSpecJson from "../../spec/bidi-direction.json" with { type: "json" };
import type { ElementKind, MarkSet } from "../l0-model/index.ts";

export type BidiDirection = "ltr" | "rtl";
export type BidiBaseDirection = "ltr" | "rtl" | "auto";
export type BidiAffinity = "backward" | "forward";

export type BidiClass =
  | "L"
  | "R"
  | "AL"
  | "EN"
  | "AN"
  | "ES"
  | "ET"
  | "CS"
  | "NSM"
  | "WS"
  | "ON"
  | "BN"
  | "LRE"
  | "RLE"
  | "PDF"
  | "LRO"
  | "RLO"
  | "LRI"
  | "RLI"
  | "FSI"
  | "PDI"
  | "LRM"
  | "RLM";

export interface BidiLogicalRun {
  readonly logicalStart: number;
  readonly logicalEnd: number;
  readonly level: number;
  readonly direction: BidiDirection;
  readonly text: string;
}

export interface BidiRawFragment {
  readonly kind: ElementKind;
  readonly text: string;
  readonly marks: MarkSet;
  readonly posFrom: number;
  readonly posTo: number;
  readonly width: number;
  readonly isDynamicField: boolean;
  readonly y?: number;
  readonly height?: number;
}

export interface BidiVisualFragment {
  readonly kind: ElementKind;
  readonly text: string;
  readonly marks: MarkSet;
  readonly posFrom: number;
  readonly posTo: number;
  readonly x: number;
  readonly width: number;
  readonly bidiLevel: number;
  readonly direction: BidiDirection;
  readonly isDynamicField: boolean;
  readonly y?: number;
  readonly height?: number;
}

export interface BidiHitTestResult {
  readonly pos: number;
  readonly affinity: BidiAffinity;
  readonly hitDynamicField: boolean;
}

export interface BidiCaretStop {
  readonly pos: number;
  readonly affinity: BidiAffinity;
}

interface ParsedRange {
  readonly start: number;
  readonly end: number;
  readonly cls: BidiClass;
}

const PARSED_RANGES: readonly ParsedRange[] = bidiSpecJson.codePointRanges.map((entry) => ({
  start: Number.parseInt(entry.start, 16),
  end: Number.parseInt(entry.end, 16),
  cls: entry.class as BidiClass,
}));

const DEFAULT_CLASS = bidiSpecJson.defaultClass as BidiClass;
const LTR_BASE_LEVEL = bidiSpecJson.embeddingLevels.ltrBase;
const RTL_BASE_LEVEL = bidiSpecJson.embeddingLevels.rtlBase;
const MAX_DEPTH = bidiSpecJson.embeddingLevels.maxDepth;

const OBJECT_REPLACEMENT_CHAR = "\uFFFC";

function charAdvanceWidth(cp: number, bold: boolean): number {
  const base = cp > 0x2e7f ? 15 : 8.5;
  return bold ? base * 1.06 : base;
}

function measureStringWidth(str: string, marks: MarkSet): number {
  const bold = marks.includes("bold");
  let w = 0;
  for (let i = 0; i < str.length; i += 1) {
    const cp = str.codePointAt(i)!;
    if (cp > 0xffff) i += 1;
    w += charAdvanceWidth(cp, bold);
  }
  return Math.ceil(w);
}

/**
 * Classifies a Unicode scalar value using the single declarative source `spec/bidi-direction.json`.
 */
export function classifyBidiCodePoint(cp: number): BidiClass {
  for (const r of PARSED_RANGES) {
    if (cp >= r.start && cp <= r.end) {
      return r.cls;
    }
  }
  return DEFAULT_CLASS;
}

function normalizeControlType(cls: BidiClass): BidiClass {
  if (cls === "LRM") return "L";
  if (cls === "RLM") return "R";
  return cls;
}

function isExplicitControl(cls: BidiClass): boolean {
  return cls === "LRE" || cls === "RLE" || cls === "PDF" || cls === "LRO" || cls === "RLO";
}

function isIsolateInitiator(cls: BidiClass): boolean {
  return cls === "LRI" || cls === "RLI" || cls === "FSI";
}

function isL1Resettable(cls: BidiClass): boolean {
  return (
    cls === "WS" ||
    cls === "LRI" ||
    cls === "RLI" ||
    cls === "FSI" ||
    cls === "PDI" ||
    cls === "LRE" ||
    cls === "RLE" ||
    cls === "LRO" ||
    cls === "RLO" ||
    cls === "PDF" ||
    cls === "BN"
  );
}

function isParagraphOrSegmentSeparator(cp: number): boolean {
  return (
    cp === 0x000a ||
    cp === 0x000b ||
    cp === 0x000d ||
    (cp >= 0x001c && cp <= 0x001f) ||
    cp === 0x0085 ||
    cp === 0x2028 ||
    cp === 0x2029
  );
}

function isNeutral(cls: BidiClass): boolean {
  return cls === "WS" || cls === "ON" || cls === "BN";
}

function isStrongForAuto(cls: BidiClass): BidiDirection | null {
  if (cls === "L") return "ltr";
  if (cls === "R" || cls === "AL") return "rtl";
  return null;
}

function detectFirstStrongDirection(
  classes: readonly BidiClass[],
  startIdx: number,
): BidiDirection {
  let isolateDepth = 0;
  for (let i = startIdx; i < classes.length; i += 1) {
    const cls = classes[i]!;
    if (cls === "LRI" || cls === "RLI" || cls === "FSI") {
      isolateDepth += 1;
      continue;
    }
    if (cls === "PDI") {
      if (isolateDepth === 0) break;
      isolateDepth -= 1;
      continue;
    }
    if (isolateDepth > 0) continue;
    const strong = isStrongForAuto(normalizeControlType(cls));
    if (strong !== null) return strong;
  }
  return "ltr";
}

/**
 * Resolves the base paragraph direction (`ltr` | `rtl`) per UAX #9 rules P2/P3.
 */
export function resolveBaseDirection(
  text: string,
  baseDir: BidiBaseDirection = "auto",
): BidiDirection {
  if (baseDir === "ltr" || baseDir === "rtl") return baseDir;
  let i = 0;
  let isolateDepth = 0;
  while (i < text.length) {
    const cp = text.codePointAt(i)!;
    const cls = classifyBidiCodePoint(cp);
    i += cp > 0xffff ? 2 : 1;
    if (cls === "LRI" || cls === "RLI" || cls === "FSI") {
      isolateDepth += 1;
      continue;
    }
    if (cls === "PDI") {
      if (isolateDepth > 0) isolateDepth -= 1;
      continue;
    }
    if (isolateDepth > 0) continue;
    const strong = isStrongForAuto(normalizeControlType(cls));
    if (strong !== null) return strong;
  }
  return bidiSpecJson.defaultBaseDirection as BidiDirection;
}

interface CharEntry {
  readonly cp: number;
  readonly start: number;
  readonly end: number;
  readonly origClass: BidiClass;
}

interface StackFrame {
  readonly level: number;
  readonly override: "none" | "L" | "R";
  readonly isolate: boolean;
}

function nextEvenLevel(level: number): number {
  return level % 2 === 0 ? level + 2 : level + 1;
}

function nextOddLevel(level: number): number {
  return level % 2 === 0 ? level + 1 : level + 2;
}

function resolveBidiCharLevels(
  text: string,
  baseDir: BidiBaseDirection = "auto",
): { entries: CharEntry[]; levels: number[]; baseLevel: number } {
  const entries: CharEntry[] = [];
  let i = 0;
  while (i < text.length) {
    const cp = text.codePointAt(i)!;
    const step = cp > 0xffff ? 2 : 1;
    entries.push({ cp, start: i, end: i + step, origClass: classifyBidiCodePoint(cp) });
    i += step;
  }

  const resolvedBase = resolveBaseDirection(text, baseDir);
  const baseLevel = resolvedBase === "rtl" ? RTL_BASE_LEVEL : LTR_BASE_LEVEL;
  const n = entries.length;
  if (n === 0) {
    return { entries, levels: [], baseLevel };
  }

  const origClasses = entries.map((e) => e.origClass);
  const types: BidiClass[] = new Array<BidiClass>(n);
  const levels: number[] = new Array<number>(n);

  // Explicit embedding / override / isolate status stack with overflow counters (UAX #9 X1–X8)
  const stack: StackFrame[] = [{ level: baseLevel, override: "none", isolate: false }];
  let overflowIsolateCount = 0;
  let overflowEmbeddingCount = 0;
  let validIsolateCount = 0;

  for (let idx = 0; idx < n; idx += 1) {
    const cls = origClasses[idx]!;
    const top = stack[stack.length - 1]!;

    if (cls === "LRE" || cls === "RLE" || cls === "LRO" || cls === "RLO") {
      const nextLv =
        cls === "LRE" || cls === "LRO" ? nextEvenLevel(top.level) : nextOddLevel(top.level);
      const override: "none" | "L" | "R" = cls === "LRO" ? "L" : cls === "RLO" ? "R" : "none";
      levels[idx] = top.level;
      types[idx] = "BN";
      if (nextLv <= MAX_DEPTH && overflowIsolateCount === 0 && overflowEmbeddingCount === 0) {
        stack.push({ level: nextLv, override, isolate: false });
      } else if (overflowIsolateCount === 0) {
        overflowEmbeddingCount += 1;
      }
      continue;
    }

    if (isIsolateInitiator(cls)) {
      levels[idx] = top.level;
      types[idx] = "ON";
      const dir =
        cls === "LRI"
          ? "ltr"
          : cls === "RLI"
            ? "rtl"
            : detectFirstStrongDirection(origClasses, idx + 1);
      const nextLv = dir === "ltr" ? nextEvenLevel(top.level) : nextOddLevel(top.level);
      if (nextLv <= MAX_DEPTH && overflowIsolateCount === 0 && overflowEmbeddingCount === 0) {
        validIsolateCount += 1;
        stack.push({ level: nextLv, override: "none", isolate: true });
      } else {
        overflowIsolateCount += 1;
      }
      continue;
    }

    if (cls === "PDI") {
      if (overflowIsolateCount > 0) {
        overflowIsolateCount -= 1;
      } else if (validIsolateCount > 0) {
        overflowEmbeddingCount = 0;
        while (stack.length > 1 && !stack[stack.length - 1]!.isolate) {
          stack.pop();
        }
        if (stack.length > 1) {
          stack.pop();
        }
        validIsolateCount -= 1;
      }
      levels[idx] = stack[stack.length - 1]!.level;
      types[idx] = "ON";
      continue;
    }

    if (cls === "PDF") {
      if (overflowIsolateCount === 0) {
        if (overflowEmbeddingCount > 0) {
          overflowEmbeddingCount -= 1;
        } else if (stack.length > 1 && !stack[stack.length - 1]!.isolate) {
          stack.pop();
        }
      }
      levels[idx] = stack[stack.length - 1]!.level;
      types[idx] = "BN";
      continue;
    }

    levels[idx] = top.level;
    if (top.override === "L") {
      types[idx] = "L";
    } else if (top.override === "R") {
      types[idx] = "R";
    } else {
      types[idx] = normalizeControlType(cls);
    }
  }

  // Match isolate initiators (LRI/RLI/FSI) with their corresponding PDI (UAX #9 BD9)
  const matchingPdi = new Int32Array(n).fill(-1);
  const matchingInitiator = new Int32Array(n).fill(-1);
  const initStack: number[] = [];
  for (let idx = 0; idx < n; idx += 1) {
    const cls = origClasses[idx]!;
    if (isIsolateInitiator(cls)) {
      initStack.push(idx);
    } else if (cls === "PDI" && initStack.length > 0) {
      const initIdx = initStack.pop()!;
      matchingPdi[initIdx] = idx;
      matchingInitiator[idx] = initIdx;
    }
  }

  // Build Level Runs (contiguous index ranges sharing the same embedding level)
  interface LevelRun {
    readonly start: number;
    readonly end: number;
    readonly level: number;
  }
  const levelRuns: LevelRun[] = [];
  const runIndexByStart = new Map<number, number>();
  let rs = 0;
  while (rs < n) {
    const lv = levels[rs]!;
    let re = rs + 1;
    while (re < n && levels[re] === lv) re += 1;
    runIndexByStart.set(rs, levelRuns.length);
    levelRuns.push({ start: rs, end: re, level: lv });
    rs = re;
  }

  // Group Level Runs into Isolating Run Sequences (UAX #9 BD13 / X10)
  for (let lrIdx = 0; lrIdx < levelRuns.length; lrIdx += 1) {
    const firstRun = levelRuns[lrIdx]!;
    // A run starting with a matched PDI continues its initiator's isolating run sequence.
    if (origClasses[firstRun.start] === "PDI" && matchingInitiator[firstRun.start] !== -1) {
      continue;
    }

    const seqIndices: number[] = [];
    let curRunIdx = lrIdx;
    while (curRunIdx !== -1) {
      const curRun = levelRuns[curRunIdx]!;
      for (let idx = curRun.start; idx < curRun.end; idx += 1) {
        seqIndices.push(idx);
      }
      const lastIdx = curRun.end - 1;
      const pdiIdx = isIsolateInitiator(origClasses[lastIdx]!) ? matchingPdi[lastIdx]! : -1;
      if (pdiIdx !== -1 && runIndexByStart.has(pdiIdx)) {
        curRunIdx = runIndexByStart.get(pdiIdx)!;
      } else {
        curRunIdx = -1;
      }
    }

    const seqLen = seqIndices.length;
    if (seqLen === 0) continue;

    const firstIdx = seqIndices[0]!;
    const lastIdx = seqIndices[seqLen - 1]!;
    const runLevel = levels[firstIdx]!;
    const prevLevel = firstIdx > 0 ? levels[firstIdx - 1]! : baseLevel;
    const nextLevel =
      isIsolateInitiator(origClasses[lastIdx]!) && matchingPdi[lastIdx] === -1
        ? baseLevel
        : lastIdx + 1 < n
          ? levels[lastIdx + 1]!
          : baseLevel;
    const sos: "L" | "R" = Math.max(prevLevel, runLevel) % 2 === 0 ? "L" : "R";
    const eos: "L" | "R" = Math.max(runLevel, nextLevel) % 2 === 0 ? "L" : "R";
    const embedDir: "L" | "R" = runLevel % 2 === 0 ? "L" : "R";

    // W1: Nonspacing marks take previous type (or sos)
    for (let s = 0; s < seqLen; s += 1) {
      const idx = seqIndices[s]!;
      if (types[idx] === "NSM") {
        types[idx] = s === 0 ? sos : types[seqIndices[s - 1]!]!;
      }
    }

    // W2: EN preceded by strong AL becomes AN
    let lastStrong: "L" | "R" | "AL" = sos;
    for (let s = 0; s < seqLen; s += 1) {
      const idx = seqIndices[s]!;
      const t = types[idx]!;
      if (t === "L" || t === "R" || t === "AL") {
        lastStrong = t;
      } else if (t === "EN" && lastStrong === "AL") {
        types[idx] = "AN";
      }
    }

    // W3: Change all ALs to R
    for (let s = 0; s < seqLen; s += 1) {
      const idx = seqIndices[s]!;
      if (types[idx] === "AL") {
        types[idx] = "R";
      }
    }

    // W4: Single ES between EN/EN -> EN; single CS between EN/EN -> EN or AN/AN -> AN
    for (let s = 1; s < seqLen - 1; s += 1) {
      const prev = types[seqIndices[s - 1]!]!;
      const curIdx = seqIndices[s]!;
      const cur = types[curIdx]!;
      const next = types[seqIndices[s + 1]!]!;
      if (cur === "ES" && prev === "EN" && next === "EN") {
        types[curIdx] = "EN";
      } else if (cur === "CS" && prev === "EN" && next === "EN") {
        types[curIdx] = "EN";
      } else if (cur === "CS" && prev === "AN" && next === "AN") {
        types[curIdx] = "AN";
      }
    }

    // W5: Sequence of ET adjacent to EN becomes EN
    let s = 0;
    while (s < seqLen) {
      if (types[seqIndices[s]!] === "ET") {
        let etEnd = s + 1;
        while (etEnd < seqLen && types[seqIndices[etEnd]!] === "ET") etEnd += 1;
        const leftIsEN = s > 0 && types[seqIndices[s - 1]!] === "EN";
        const rightIsEN = etEnd < seqLen && types[seqIndices[etEnd]!] === "EN";
        if (leftIsEN || rightIsEN) {
          for (let q = s; q < etEnd; q += 1) types[seqIndices[q]!] = "EN";
        }
        s = etEnd;
      } else {
        s += 1;
      }
    }

    // W6: Remaining separators and terminators become ON
    for (let q = 0; q < seqLen; q += 1) {
      const idx = seqIndices[q]!;
      const t = types[idx]!;
      if (t === "ES" || t === "ET" || t === "CS") {
        types[idx] = "ON";
      }
    }

    // W7: EN preceded by strong L becomes L
    lastStrong = sos;
    for (let q = 0; q < seqLen; q += 1) {
      const idx = seqIndices[q]!;
      const t = types[idx]!;
      if (t === "L" || t === "R") {
        lastStrong = t;
      } else if (t === "EN" && lastStrong === "L") {
        types[idx] = "L";
      }
    }

    // N1 & N2: Neutrals take surrounding strong direction (EN/AN count as R), else embedding dir
    let q = 0;
    while (q < seqLen) {
      if (isNeutral(types[seqIndices[q]!]!)) {
        let nEnd = q + 1;
        while (nEnd < seqLen && isNeutral(types[seqIndices[nEnd]!]!)) nEnd += 1;

        const leftType = q > 0 ? types[seqIndices[q - 1]!]! : sos;
        const rightType = nEnd < seqLen ? types[seqIndices[nEnd]!]! : eos;
        const leftStrong: "L" | "R" = leftType === "L" ? "L" : "R";
        const rightStrong: "L" | "R" = rightType === "L" ? "L" : "R";
        const resolvedNeutral: "L" | "R" = leftStrong === rightStrong ? leftStrong : embedDir;

        for (let m = q; m < nEnd; m += 1) {
          types[seqIndices[m]!] = resolvedNeutral;
        }
        q = nEnd;
      } else {
        q += 1;
      }
    }

    // I1 & I2: Implicit level adjustment
    for (let m = 0; m < seqLen; m += 1) {
      const idx = seqIndices[m]!;
      if (isExplicitControl(origClasses[idx]!)) {
        continue;
      }
      const t = types[idx]!;
      const curLv = levels[idx]!;
      if (curLv % 2 === 0) {
        if (t === "R") levels[idx] = curLv + 1;
        else if (t === "AN" || t === "EN") levels[idx] = curLv + 2;
      } else {
        if (t === "L" || t === "EN" || t === "AN") levels[idx] = curLv + 1;
      }
    }
  }

  // Rule L1: Reset segment/paragraph separators and trailing whitespace/format chars to baseLevel
  for (let idx = 0; idx < n; idx += 1) {
    if (isParagraphOrSegmentSeparator(entries[idx]!.cp)) {
      levels[idx] = baseLevel;
      for (let b = idx - 1; b >= 0 && isL1Resettable(origClasses[b]!); b -= 1) {
        levels[b] = baseLevel;
      }
    }
  }
  for (let b = n - 1; b >= 0 && isL1Resettable(origClasses[b]!); b -= 1) {
    levels[b] = baseLevel;
  }

  return { entries, levels, baseLevel };
}

/**
 * Pure UAX #9 BiDi run resolver.
 * Returns contiguous logical runs whose `[logicalStart, logicalEnd)` partition `[0, text.length]`.
 */
export function resolveBidiRuns(
  text: string,
  baseDir: BidiBaseDirection = "auto",
): readonly BidiLogicalRun[] {
  if (text.length === 0) return [];
  const { entries, levels } = resolveBidiCharLevels(text, baseDir);
  const runs: BidiLogicalRun[] = [];

  let runStartIdx = 0;
  while (runStartIdx < entries.length) {
    const level = levels[runStartIdx]!;
    let runEndIdx = runStartIdx + 1;
    while (runEndIdx < entries.length && levels[runEndIdx] === level) {
      runEndIdx += 1;
    }
    const logicalStart = entries[runStartIdx]!.start;
    const logicalEnd = entries[runEndIdx - 1]!.end;
    runs.push({
      logicalStart,
      logicalEnd,
      level,
      direction: level % 2 === 0 ? "ltr" : "rtl",
      text: text.slice(logicalStart, logicalEnd),
    });
    runStartIdx = runEndIdx;
  }

  return runs;
}

/**
 * Reorders logical runs into visual left-to-right order per UAX #9 Rule L2:
 * reverse any contiguous sequence of runs at level `>= L`, from `maxLevel` down to lowest odd level.
 */
export function reorderVisualRuns<T extends { readonly level: number }>(
  runs: readonly T[],
): readonly T[] {
  if (runs.length <= 1) return [...runs];

  let maxLevel = 0;
  let lowestOdd = Number.POSITIVE_INFINITY;
  for (const r of runs) {
    if (r.level > maxLevel) maxLevel = r.level;
    if (r.level % 2 === 1 && r.level < lowestOdd) lowestOdd = r.level;
  }

  const out = [...runs];
  if (!Number.isFinite(lowestOdd)) return out;

  for (let level = maxLevel; level >= lowestOdd; level -= 1) {
    let i = 0;
    while (i < out.length) {
      if (out[i]!.level < level) {
        i += 1;
        continue;
      }
      let j = i + 1;
      while (j < out.length && out[j]!.level >= level) {
        j += 1;
      }
      // Reverse slice [i, j)
      let left = i;
      let right = j - 1;
      while (left < right) {
        const tmp = out[left]!;
        out[left] = out[right]!;
        out[right] = tmp;
        left += 1;
        right -= 1;
      }
      i = j;
    }
  }

  return out;
}

/**
 * Splits mixed-direction text fragments into single-level BiDi sub-fragments, preserves atomic
 * inline fragments at their surrounding embedding level, reorders left-to-right per UAX #9 L2,
 * and positions fragments with exact `x`, `width`, `[posFrom, posTo]`, and `bidiLevel`.
 */
export function layoutLineVisualFragments(
  rawFragments: readonly BidiRawFragment[],
  lineStartX: number,
  lineWidth: number,
  baseDir: BidiBaseDirection = "ltr",
): readonly BidiVisualFragment[] {
  if (rawFragments.length === 0) return [];

  // Build virtual line text so BiDi resolves across adjacent text & atomic fragments.
  let virtualText = "";
  const fragSlices: Array<{ vStart: number; vEnd: number }> = [];
  for (const frag of rawFragments) {
    const vStart = virtualText.length;
    const chunk = frag.kind === "text" ? frag.text : OBJECT_REPLACEMENT_CHAR;
    virtualText += chunk;
    fragSlices.push({ vStart, vEnd: virtualText.length });
  }

  const resolvedBase = resolveBaseDirection(virtualText, baseDir);
  const { entries, levels, baseLevel } = resolveBidiCharLevels(virtualText, resolvedBase);

  // Build lookup from UTF-16 offset in `virtualText` -> resolved embedding level
  const offsetLevels = new Array<number>(virtualText.length).fill(baseLevel);
  for (let i = 0; i < entries.length; i += 1) {
    const e = entries[i]!;
    const lv = levels[i]!;
    for (let u = e.start; u < e.end; u += 1) {
      offsetLevels[u] = lv;
    }
  }

  interface PendingFrag {
    readonly kind: ElementKind;
    readonly text: string;
    readonly marks: MarkSet;
    readonly posFrom: number;
    readonly posTo: number;
    readonly width: number;
    readonly level: number;
    readonly direction: BidiDirection;
    readonly isDynamicField: boolean;
    readonly y?: number;
    readonly height?: number;
  }

  const pending: PendingFrag[] = [];

  for (let fi = 0; fi < rawFragments.length; fi += 1) {
    const frag = rawFragments[fi]!;
    const slice = fragSlices[fi]!;

    if (frag.kind !== "text" || frag.text.length === 0) {
      const lv = slice.vStart < offsetLevels.length ? offsetLevels[slice.vStart]! : baseLevel;
      pending.push({
        kind: frag.kind,
        text: frag.text,
        marks: frag.marks,
        posFrom: frag.posFrom,
        posTo: frag.posTo,
        width: frag.width,
        level: lv,
        direction: lv % 2 === 0 ? "ltr" : "rtl",
        isDynamicField: frag.isDynamicField,
        ...(frag.y !== undefined ? { y: frag.y } : {}),
        ...(frag.height !== undefined ? { height: frag.height } : {}),
      });
      continue;
    }

    // Split text fragment wherever BiDi level changes
    const subParts: Array<{ start: number; end: number; level: number; rawW: number }> = [];
    let s = 0;
    while (s < frag.text.length) {
      const lv = offsetLevels[slice.vStart + s]!;
      let e = s + 1;
      while (e < frag.text.length && offsetLevels[slice.vStart + e] === lv) {
        e += 1;
      }
      const subStr = frag.text.slice(s, e);
      subParts.push({
        start: s,
        end: e,
        level: lv,
        rawW: measureStringWidth(subStr, frag.marks),
      });
      s = e;
    }

    if (subParts.length === 1) {
      const part = subParts[0]!;
      pending.push({
        kind: frag.kind,
        text: frag.text,
        marks: frag.marks,
        posFrom: frag.posFrom,
        posTo: frag.posTo,
        width: frag.width,
        level: part.level,
        direction: part.level % 2 === 0 ? "ltr" : "rtl",
        isDynamicField: frag.isDynamicField,
        ...(frag.y !== undefined ? { y: frag.y } : {}),
        ...(frag.height !== undefined ? { height: frag.height } : {}),
      });
    } else {
      const totalRaw = subParts.reduce((acc, p) => acc + p.rawW, 0);
      let usedW = 0;
      for (let pi = 0; pi < subParts.length; pi += 1) {
        const part = subParts[pi]!;
        const isLast = pi === subParts.length - 1;
        const w =
          totalRaw === frag.width
            ? part.rawW
            : isLast
              ? Math.max(0, frag.width - usedW)
              : totalRaw > 0
                ? Math.round((part.rawW / totalRaw) * frag.width)
                : 0;
        usedW += w;
        pending.push({
          kind: frag.kind,
          text: frag.text.slice(part.start, part.end),
          marks: frag.marks,
          posFrom: frag.posFrom + part.start,
          posTo: frag.posFrom + part.end,
          width: w,
          level: part.level,
          direction: part.level % 2 === 0 ? "ltr" : "rtl",
          isDynamicField: frag.isDynamicField,
          ...(frag.y !== undefined ? { y: frag.y } : {}),
          ...(frag.height !== undefined ? { height: frag.height } : {}),
        });
      }
    }
  }

  const ordered = reorderVisualRuns(pending);
  let totalFragmentWidth = 0;
  for (const f of ordered) totalFragmentWidth += f.width;

  let cursorX =
    resolvedBase === "rtl" && totalFragmentWidth < lineWidth
      ? lineStartX + lineWidth - totalFragmentWidth
      : lineStartX;

  const out: BidiVisualFragment[] = [];
  for (const f of ordered) {
    out.push({
      kind: f.kind,
      text: f.text,
      marks: f.marks,
      posFrom: f.posFrom,
      posTo: f.posTo,
      x: cursorX,
      width: f.width,
      bidiLevel: f.level,
      direction: f.direction,
      isDynamicField: f.isDynamicField,
      ...(f.y !== undefined ? { y: f.y } : {}),
      ...(f.height !== undefined ? { height: f.height } : {}),
    });
    cursorX += f.width;
  }

  return out;
}

function scaledSubWidth(frag: BidiVisualFragment, utf16PrefixLen: number): number {
  if (utf16PrefixLen <= 0) return 0;
  if (utf16PrefixLen >= frag.text.length) return frag.width;
  const fullRaw = measureStringWidth(frag.text, frag.marks);
  if (fullRaw <= 0) return (frag.width * utf16PrefixLen) / frag.text.length;
  const prefixRaw = measureStringWidth(frag.text.slice(0, utf16PrefixLen), frag.marks);
  if (fullRaw === frag.width) return prefixRaw;
  return (prefixRaw / fullRaw) * frag.width;
}

function trailingEdgeX(frag: BidiVisualFragment): number {
  return frag.direction === "ltr" ? frag.x + frag.width : frag.x;
}

function leadingEdgeX(frag: BidiVisualFragment): number {
  return frag.direction === "ltr" ? frag.x : frag.x + frag.width;
}

function clampToCodePointBoundary(
  visualFragments: readonly BidiVisualFragment[],
  logicalPos: number,
): number {
  for (const frag of visualFragments) {
    if (frag.kind !== "text" || logicalPos <= frag.posFrom || logicalPos >= frag.posTo) {
      continue;
    }
    const rel = logicalPos - frag.posFrom;
    if (rel > 0 && rel < frag.text.length) {
      const cur = frag.text.charCodeAt(rel);
      const prev = frag.text.charCodeAt(rel - 1);
      if (cur >= 0xdc00 && cur <= 0xdfff && prev >= 0xd800 && prev <= 0xdbff) {
        return logicalPos - 1;
      }
    }
    return logicalPos;
  }
  return logicalPos;
}

/**
 * Resolves the visual X coordinate for a logical caret `(logicalPos, affinity)` on a BiDi line.
 * Disambiguates LTR<->RTL split-caret boundaries via `affinity`:
 * - `"backward"` -> trailing visual edge of preceding run (`x + width` for LTR, `x` for RTL)
 * - `"forward"`  -> leading visual edge of following run (`x` for LTR, `x + width` for RTL)
 */
export function queryBidiCaretX(
  visualFragments: readonly BidiVisualFragment[],
  linePosFrom: number,
  lineStartX: number,
  lineWidth: number,
  baseDir: BidiDirection,
  logicalPos: number,
  affinity: BidiAffinity,
): number {
  if (visualFragments.length === 0) {
    return baseDir === "rtl" ? lineStartX + lineWidth : lineStartX;
  }

  const clampedPos = clampToCodePointBoundary(visualFragments, logicalPos);

  let prevFrag: BidiVisualFragment | undefined;
  let nextFrag: BidiVisualFragment | undefined;
  let maxPosTo = linePosFrom;
  let lastLogicalFrag = visualFragments[0]!;

  for (const frag of visualFragments) {
    if (frag.posTo > maxPosTo) {
      maxPosTo = frag.posTo;
      lastLogicalFrag = frag;
    }
    if (frag.posTo > frag.posFrom) {
      if (frag.posTo === clampedPos) prevFrag = frag;
      if (frag.posFrom === clampedPos) nextFrag = frag;
      if (clampedPos > frag.posFrom && clampedPos < frag.posTo) {
        if (frag.kind === "text") {
          const offset = clampedPos - frag.posFrom;
          const dx = scaledSubWidth(frag, offset);
          return frag.direction === "ltr" ? frag.x + dx : frag.x + frag.width - dx;
        }
        return affinity === "backward" ? trailingEdgeX(frag) : leadingEdgeX(frag);
      }
    }
  }

  if (prevFrag && nextFrag) {
    return affinity === "backward" ? trailingEdgeX(prevFrag) : leadingEdgeX(nextFrag);
  }
  if (prevFrag) return trailingEdgeX(prevFrag);
  if (nextFrag) return leadingEdgeX(nextFrag);

  if (clampedPos <= linePosFrom) {
    return baseDir === "rtl" ? lineStartX + lineWidth : lineStartX;
  }
  return trailingEdgeX(lastLogicalFrag);
}

/**
 * Hit-tests a visual `clickX` coordinate against laid-out BiDi fragments.
 * - Dynamic fields (`isDynamicField === true`) strictly snap to `posFrom` (ADR-06).
 * - Inside RTL text fragments, X runs right-to-left (right edge -> `posFrom`, left edge -> `posTo`).
 */
export function hitTestBidiFragments(
  visualFragments: readonly BidiVisualFragment[],
  linePosFrom: number,
  _lineStartX: number,
  clickX: number,
): BidiHitTestResult {
  if (visualFragments.length === 0) {
    return { pos: linePosFrom, affinity: "forward", hitDynamicField: false };
  }

  const first = visualFragments[0]!;
  if (clickX < first.x) {
    return first.direction === "ltr"
      ? { pos: first.posFrom, affinity: "forward", hitDynamicField: false }
      : { pos: first.posTo, affinity: "backward", hitDynamicField: false };
  }

  for (const frag of visualFragments) {
    if (clickX >= frag.x && clickX <= frag.x + frag.width) {
      if (frag.isDynamicField) {
        return { pos: frag.posFrom, affinity: "forward", hitDynamicField: true };
      }

      if (frag.kind !== "text" || frag.text.length === 0) {
        const mid = frag.x + frag.width / 2;
        const leftHalf = clickX <= mid;
        if (frag.direction === "ltr") {
          return leftHalf
            ? { pos: frag.posFrom, affinity: "forward", hitDynamicField: false }
            : { pos: frag.posTo, affinity: "backward", hitDynamicField: false };
        }
        return leftHalf
          ? { pos: frag.posTo, affinity: "backward", hitDynamicField: false }
          : { pos: frag.posFrom, affinity: "forward", hitDynamicField: false };
      }

      const bold = frag.marks.includes("bold");
      const fullRaw = measureStringWidth(frag.text, frag.marks);
      const scale = fullRaw > 0 ? frag.width / fullRaw : 1;

      if (frag.direction === "ltr") {
        let accX = frag.x;
        let i = 0;
        while (i < frag.text.length) {
          const cp = frag.text.codePointAt(i)!;
          const step = cp > 0xffff ? 2 : 1;
          const gw = charAdvanceWidth(cp, bold) * scale;
          if (clickX <= accX + gw / 2) {
            return { pos: frag.posFrom + i, affinity: "forward", hitDynamicField: false };
          }
          accX += gw;
          i += step;
        }
        return { pos: frag.posTo, affinity: "backward", hitDynamicField: false };
      }

      // RTL text fragment: logical offset increases from RIGHT edge leftward
      let accX = frag.x + frag.width;
      let i = 0;
      while (i < frag.text.length) {
        const cp = frag.text.codePointAt(i)!;
        const step = cp > 0xffff ? 2 : 1;
        const gw = charAdvanceWidth(cp, bold) * scale;
        if (clickX >= accX - gw / 2) {
          return { pos: frag.posFrom + i, affinity: "forward", hitDynamicField: false };
        }
        accX -= gw;
        i += step;
      }
      return { pos: frag.posTo, affinity: "backward", hitDynamicField: false };
    }
  }

  const last = visualFragments[visualFragments.length - 1]!;
  return last.direction === "ltr"
    ? { pos: last.posTo, affinity: "backward", hitDynamicField: false }
    : { pos: last.posFrom, affinity: "forward", hitDynamicField: false };
}

/**
 * Enumerates canonical visual caret stops left-to-right across a laid-out BiDi line.
 * Collapses duplicate `(pos, x)` stops across adjacent same-direction fragments while preserving
 * both `backward` and `forward` stops when they sit at distinct visual `x` coordinates (split caret).
 */
export function buildVisualCaretStops(
  visualFragments: readonly BidiVisualFragment[],
  linePosFrom: number,
): readonly BidiCaretStop[] {
  if (visualFragments.length === 0) {
    return [{ pos: linePosFrom, affinity: "forward" }];
  }

  const stops: Array<BidiCaretStop & { readonly x: number }> = [];
  const pushStop = (pos: number, affinity: BidiAffinity, x: number): void => {
    const prev = stops[stops.length - 1];
    if (prev && prev.pos === pos && (prev.affinity === affinity || Math.abs(prev.x - x) <= 1e-6)) {
      return;
    }
    stops.push({ pos, affinity, x });
  };

  for (const frag of visualFragments) {
    const offsets: number[] = [0];
    if (frag.kind === "text" && frag.text.length > 0) {
      let i = 0;
      while (i < frag.text.length) {
        const cp = frag.text.codePointAt(i)!;
        i += cp > 0xffff ? 2 : 1;
        offsets.push(i);
      }
    } else if (frag.posTo > frag.posFrom) {
      offsets.push(frag.posTo - frag.posFrom);
    }

    const offsetX = (off: number): number => {
      if (frag.kind === "text" && frag.text.length > 0) {
        const dx = scaledSubWidth(frag, off);
        return frag.direction === "ltr" ? frag.x + dx : frag.x + frag.width - dx;
      }
      if (off === 0) return leadingEdgeX(frag);
      return trailingEdgeX(frag);
    };

    if (frag.direction === "ltr") {
      for (let oi = 0; oi < offsets.length; oi += 1) {
        const off = offsets[oi]!;
        const isEnd = oi === offsets.length - 1;
        pushStop(frag.posFrom + off, isEnd ? "backward" : "forward", offsetX(off));
      }
    } else {
      for (let oi = offsets.length - 1; oi >= 0; oi -= 1) {
        const off = offsets[oi]!;
        const isHighEnd = oi === offsets.length - 1;
        pushStop(frag.posFrom + off, isHighEnd ? "backward" : "forward", offsetX(off));
      }
    }
  }

  return stops.map(({ pos, affinity }) => ({ pos, affinity }));
}

/**
 * Steps the visual caret one stop left or right across a BiDi line in screen order
 * without stalling or oscillating at LTR<->RTL transitions.
 */
export function stepVisualCaret(
  visualFragments: readonly BidiVisualFragment[],
  linePosFrom: number,
  currentPos: number,
  currentAffinity: BidiAffinity,
  arrow: "left" | "right",
): BidiCaretStop {
  const stops = buildVisualCaretStops(visualFragments, linePosFrom);
  if (stops.length === 0) {
    return { pos: linePosFrom, affinity: "forward" };
  }

  const clampedPos = clampToCodePointBoundary(visualFragments, currentPos);

  let idx = stops.findIndex((s) => s.pos === clampedPos && s.affinity === currentAffinity);
  if (idx === -1) {
    idx = stops.findIndex((s) => s.pos === clampedPos);
  }
  if (idx === -1) {
    let bestIdx = 0;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let si = 0; si < stops.length; si += 1) {
      const dist = Math.abs(stops[si]!.pos - clampedPos);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = si;
      }
    }
    return stops[bestIdx]!;
  }

  const nextIdx = arrow === "right" ? Math.min(stops.length - 1, idx + 1) : Math.max(0, idx - 1);
  return stops[nextIdx]!;
}
