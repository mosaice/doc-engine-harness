export type CommandFocusEffect = "document_mutation" | "ui" | "host_side_effect";

export interface FocusState {
  readonly owner: "document_surface" | `overlay:${string}`;
  readonly epoch: number;
  readonly lastCause: string;
}

/**
 * Instance-level Keyboard Focus Owner statechart (Domain 02 §2.5).
 * Replaces scattered `.focus()` / `.blur()` patches and hardcoded 4-command focus-restore booleans.
 */
export class FocusOwnerStatechart {
  private state: FocusState = {
    owner: "document_surface",
    epoch: 0,
    lastCause: "init",
  };

  public getSnapshot(): FocusState {
    return this.state;
  }

  /** Overlay / dropdown / modal borrows focus while holding surface epoch. */
  public holdSurface(overlayId: string, cause: string): number {
    const nextEpoch = this.state.epoch + 1;
    this.state = {
      owner: `overlay:${overlayId}`,
      epoch: nextEpoch,
      lastCause: cause,
    };
    return nextEpoch;
  }

  /** Explicit focus return after Esc / dialog submit, guarded by epoch against stale async timers. */
  public handBack(expectedEpoch: number, cause: string): FocusState {
    if (expectedEpoch !== this.state.epoch) {
      return this.state;
    }
    this.state = {
      owner: "document_surface",
      epoch: this.state.epoch + 1,
      lastCause: cause,
    };
    return this.state;
  }

  /** Settles focus ownership after command execution based on declarative command `effect`. */
  public settleAfterCommand(effect: CommandFocusEffect, commandId: string): FocusState {
    if (effect === "document_mutation" && this.state.owner !== "document_surface") {
      this.state = {
        owner: "document_surface",
        epoch: this.state.epoch + 1,
        lastCause: `command:${commandId}`,
      };
    }
    return this.state;
  }
}
