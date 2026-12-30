import type { CollabTransport } from "../../src/adapters/transports/types.ts";
import type { SendableBatch, WireStepEnvelope } from "../../src/l7-collab/index.ts";

/**
 * In-memory single-user transport test helper that immediately confirms submitted batches.
 */
export class StandaloneTransport implements CollabTransport {
  public readonly transportId: string;
  public readonly mode = "standalone" as const;

  private readonly commitListeners = new Set<(envelopes: readonly WireStepEnvelope[]) => void>();
  private version = 0;
  private disposed = false;

  public constructor(transportId = "standalone", initialVersion = 0) {
    this.transportId = transportId;
    this.version = initialVersion;
  }

  public getVersion(): number {
    return this.version;
  }

  public sendSteps(batch: SendableBatch): void {
    if (this.disposed || batch.steps.length === 0) return;
    const envelopes: WireStepEnvelope[] = [];
    for (const step of batch.steps) {
      this.version += 1;
      envelopes.push({
        version: this.version,
        clientId: batch.clientId,
        step,
      });
    }
    for (const listener of this.commitListeners) {
      listener(envelopes);
    }
  }

  public onCommit(listener: (envelopes: readonly WireStepEnvelope[]) => void): () => void {
    this.commitListeners.add(listener);
    return () => {
      this.commitListeners.delete(listener);
    };
  }

  public dispose(): void {
    this.disposed = true;
    this.commitListeners.clear();
  }
}
