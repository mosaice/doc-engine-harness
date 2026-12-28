import { Mapping, type StepMap } from "../l5-step/index.ts";

/**
 * Prepends a rollback map (plus an optional rebased map clamped at the frontier) to a frontier
 * `Mapping`, shifting all recorded mirror indices by the number of prepended maps.
 * Single shared implementation for wire-side OT rebase (`network-sandbox` / `ot-collab` /
 * `broadcast-sequencer`).
 */
export function prependRollbackToFrontier(
  frontier: Mapping,
  rollbackMap: StepMap,
  rebasedMap?: StepMap,
): Mapping {
  const shiftedMirrors = new Map<number, number>();
  for (const [k, v] of frontier.mirrors) {
    shiftedMirrors.set(k + 1, v + 1);
  }
  if (rebasedMap) {
    const rebasedIdx = frontier.maps.length + 1;
    shiftedMirrors.set(0, rebasedIdx);
    return new Mapping([rollbackMap, ...frontier.maps, rebasedMap], shiftedMirrors);
  }
  return new Mapping([rollbackMap, ...frontier.maps], shiftedMirrors);
}
