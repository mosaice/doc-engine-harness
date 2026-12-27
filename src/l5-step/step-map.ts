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

export class Mapping {
  public readonly maps: readonly StepMap[];

  public constructor(maps: readonly StepMap[] = []) {
    this.maps = maps;
  }

  public appendMap(map: StepMap): Mapping {
    if (map.isEmpty()) return this;
    return new Mapping([...this.maps, map]);
  }

  public appendMapping(other: Mapping): Mapping {
    if (other.maps.length === 0) return this;
    return new Mapping([...this.maps, ...other.maps]);
  }

  public mapResult(pos: number, assoc: -1 | 1 = 1): MapResult {
    let current = pos;
    let deleted = false;
    for (const stepMap of this.maps) {
      const res = stepMap.mapResult(current, assoc);
      current = res.pos;
      if (res.deleted) deleted = true;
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
