export interface MapResult {
  readonly pos: number;
  readonly deleted: boolean;
}

export type DiffTriple = readonly [from: number, oldSize: number, newSize: number];

/**
 * Pure positional interval map produced by every atomic L5 Step.
 * `assoc = -1` attaches to the left of an insertion point; `assoc = 1` pushes to the right.
 */
export class StepMap {
  public static readonly EMPTY = new StepMap([]);

  public readonly ranges: readonly DiffTriple[];

  public constructor(ranges: readonly DiffTriple[]) {
    this.ranges = ranges;
  }

  public isEmpty(): boolean {
    return this.ranges.length === 0;
  }

  public mapResult(pos: number, assoc: -1 | 1 = 1): MapResult {
    let diff = 0;
    for (const [start, oldSize, newSize] of this.ranges) {
      const end = start + oldSize;
      if (pos < start) {
        return { pos: pos + diff, deleted: false };
      }
      if (pos <= end) {
        if (oldSize === 0) {
          const offset = assoc < 0 ? 0 : newSize;
          return { pos: start + diff + offset, deleted: false };
        }
        if (pos === start && assoc < 0) {
          return { pos: start + diff, deleted: false };
        }
        if (pos === end && assoc > 0) {
          return { pos: start + diff + newSize, deleted: false };
        }
        const mappedSide = assoc < 0 ? start + diff : start + diff + newSize;
        return { pos: mappedSide, deleted: true };
      }
      diff += newSize - oldSize;
    }
    return { pos: pos + diff, deleted: false };
  }

  public map(pos: number, assoc: -1 | 1 = 1): number {
    return this.mapResult(pos, assoc).pos;
  }

  public invert(): StepMap {
    let diff = 0;
    const inverted: DiffTriple[] = [];
    for (const [start, oldSize, newSize] of this.ranges) {
      inverted.push([start + diff, newSize, oldSize]);
      diff += newSize - oldSize;
    }
    return new StepMap(inverted);
  }
}

function recoverThroughMirror(
  rollbackMap: StepMap,
  rebasedMap: StepMap,
  pos: number,
): number | null {
  for (let r = 0; r < rollbackMap.ranges.length; r += 1) {
    const [start, oldSize] = rollbackMap.ranges[r]!;
    if (pos >= start && pos <= start + oldSize) {
      const target = rebasedMap.ranges[r] ?? rebasedMap.ranges[0];
      if (!target) return null;
      const [rebasedStart, , newSize] = target;
      const relOffset = pos - start;
      return rebasedStart + Math.min(newSize, Math.max(0, relOffset));
    }
  }
  return null;
}

export class Mapping {
  public readonly maps: readonly StepMap[];
  public readonly mirrors: ReadonlyMap<number, number>;

  public constructor(
    maps: readonly StepMap[] = [],
    mirrors: ReadonlyMap<number, number> = new Map(),
  ) {
    this.maps = maps;
    this.mirrors = mirrors;
  }

  public setMirror(a: number, b: number): Mapping {
    const next = new Map(this.mirrors);
    next.set(a, b);
    return new Mapping(this.maps, next);
  }

  public appendMap(map: StepMap, mirrorIndex?: number): Mapping {
    if (map.isEmpty()) return this;
    const nextIdx = this.maps.length;
    const nextMaps = [...this.maps, map];
    if (mirrorIndex === undefined) {
      return new Mapping(nextMaps, this.mirrors);
    }
    const nextMirrors = new Map(this.mirrors);
    nextMirrors.set(mirrorIndex, nextIdx);
    return new Mapping(nextMaps, nextMirrors);
  }

  public appendMapping(other: Mapping): Mapping {
    if (other.maps.length === 0) return this;
    const offset = this.maps.length;
    const nextMirrors = new Map(this.mirrors);
    for (const [k, v] of other.mirrors) {
      nextMirrors.set(k + offset, v + offset);
    }
    return new Mapping([...this.maps, ...other.maps], nextMirrors);
  }

  public mapResult(pos: number, assoc: -1 | 1 = 1): MapResult {
    let current = pos;
    let deleted = false;
    for (let i = 0; i < this.maps.length; i += 1) {
      const stepMap = this.maps[i]!;
      const res = stepMap.mapResult(current, assoc);
      if (res.deleted) {
        const mirrorIdx = this.mirrors.get(i);
        if (mirrorIdx !== undefined && mirrorIdx > i && mirrorIdx < this.maps.length) {
          const recovered = recoverThroughMirror(stepMap, this.maps[mirrorIdx]!, current);
          if (recovered !== null) {
            current = recovered;
            i = mirrorIdx;
            continue;
          }
        }
        deleted = true;
      }
      current = res.pos;
    }
    return { pos: current, deleted };
  }

  public map(pos: number, assoc: -1 | 1 = 1): number {
    return this.mapResult(pos, assoc).pos;
  }

  public invert(): Mapping {
    const inv: StepMap[] = [];
    for (let i = this.maps.length - 1; i >= 0; i -= 1) {
      inv.push(this.maps[i]!.invert());
    }
    return new Mapping(inv);
  }

  /**
   * Computes the bounding dirty interval `[oldFrom, oldTo]` in the initial document before this
   * mapping was applied (used by L8 incremental layout dirty-root resolution).
   */
  public touchedRangeInOldDoc(): { readonly oldFrom: number; readonly oldTo: number } | null {
    if (this.maps.length === 0) return null;
    let minOld = Number.POSITIVE_INFINITY;
    let maxOld = Number.NEGATIVE_INFINITY;

    for (let i = 0; i < this.maps.length; i += 1) {
      const map = this.maps[i]!;
      const prefixInverse = new Mapping(this.maps.slice(0, i)).invert();
      for (const [start, oldSize] of map.ranges) {
        const mappedStart = prefixInverse.map(start, -1);
        const mappedEnd = prefixInverse.map(start + oldSize, 1);
        if (mappedStart < minOld) minOld = mappedStart;
        if (mappedEnd > maxOld) maxOld = mappedEnd;
      }
    }

    return minOld <= maxOld ? { oldFrom: minOld, oldTo: maxOld } : null;
  }
}
