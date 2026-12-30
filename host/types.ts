import type { RawResourceAsset } from "../src/l1-input/index.ts";
import type { ResolvedFontStyle } from "../src/l8-layout/index.ts";

export type { RawResourceAsset, ResolvedFontStyle };

export interface HostTextMeasurer {
  readonly measurerId: string;
  measureWidth(text: string, style: ResolvedFontStyle): number;
  measurePrefixes(text: string, style: ResolvedFontStyle): readonly number[];
}

export interface RawBrowserBroadcastBus {
  postMessage(msg: unknown): void;
  subscribe(handler: (msg: unknown) => void): () => void;
  close(): void;
}

export interface AsyncLockLeaseProvider {
  tryAcquire(onAcquired: (release: () => void) => void, onLost?: () => void): () => void;
}

export type SurfaceZone = "header" | "footer" | "body";

export interface ClipboardSerializeResult {
  readonly privateJson?: string;
  readonly html?: string;
  readonly plainText: string;
}

export interface ClipboardPastePayload {
  readonly privateJson?: string;
  readonly html?: string;
  readonly plainText?: string;
  readonly resources?: readonly RawResourceAsset[];
}

export interface TextUnitRange {
  readonly from: number;
  readonly to: number;
}
