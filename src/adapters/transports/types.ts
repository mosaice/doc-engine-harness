import type { SendableBatch, WireStepEnvelope } from "../../l7-collab/index.ts";
import type { CanonicalDocBundle } from "../codecs/types.ts";

export type CollabTransportMode = "standalone" | "sandbox" | "broadcast_tab";

export interface CollabTransport {
  readonly transportId: string;
  readonly mode: CollabTransportMode;
  sendSteps(batch: SendableBatch): void;
  onCommit(listener: (envelopes: readonly WireStepEnvelope[]) => void): () => void;
  onSnapshot?(listener: (bundle: CanonicalDocBundle, committedVersion: number) => void): () => void;
  dispose(): void;
}
