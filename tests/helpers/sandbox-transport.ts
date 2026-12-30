import type { CollabTransport } from "../../src/adapters/transports/types.ts";
import type {
  CollabNetworkSandbox,
  ConvergenceReport,
  SendableBatch,
  WireStepEnvelope,
} from "../../src/l7-collab/index.ts";

/**
 * Thin `CollabTransport` test helper wrapping `CollabNetworkSandbox`.
 */
export class SandboxFlightQueueTransport implements CollabTransport {
  public readonly transportId: string;
  public readonly mode = "sandbox" as const;

  private readonly sandbox: CollabNetworkSandbox;
  private readonly clientId: string;
  private readonly commitListeners = new Set<(envelopes: readonly WireStepEnvelope[]) => void>();
  private disposed = false;

  public constructor(sandbox: CollabNetworkSandbox, clientId: string) {
    this.sandbox = sandbox;
    this.clientId = clientId;
    this.transportId = `sandbox:${clientId}`;
  }

  public sendSteps(batch: SendableBatch): void {
    if (this.disposed || batch.steps.length === 0) return;
    this.sandbox.applyLocalSteps(this.clientId, batch.steps);
  }

  public flushAll(): ConvergenceReport {
    const res = this.sandbox.flushAllQueuesToQuiescence();
    const received = res.receiveResultsByClient.get(this.clientId);
    if (received && received.length > 0) {
      const serverSteps = this.sandbox.getServer().getStepsSince(0);
      const latest = received[received.length - 1]!;
      const delivered = serverSteps.filter((env) => env.version <= latest.collab.version);
      if (delivered.length > 0) {
        for (const listener of this.commitListeners) {
          listener(delivered);
        }
      }
    }
    return res.convergence;
  }

  public deliverInbound(): readonly WireStepEnvelope[] {
    if (this.disposed) return [];
    const res = this.sandbox.deliverInboundToClient(this.clientId);
    if (res.deliveredEnvelopes.length > 0) {
      for (const listener of this.commitListeners) {
        listener(res.deliveredEnvelopes);
      }
    }
    return res.deliveredEnvelopes;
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
