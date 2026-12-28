export interface ResolvedFontStyle {
  readonly fontFamily: string;
  readonly fontSizePx: number;
  readonly fontWeight: 400 | 700;
  readonly fontStyle: "normal" | "italic";
}

export interface HostTextMeasurer {
  readonly measurerId: string;
  measureWidth(text: string, style: ResolvedFontStyle): number;
  measurePrefixes(text: string, style: ResolvedFontStyle): readonly number[];
}

export interface BroadcastMessageBus {
  postMessage(msg: unknown): void;
  subscribe(handler: (msg: unknown) => void): () => void;
  close(): void;
}

export interface LeaderLeaseProvider {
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
}

export interface TextUnitRange {
  readonly from: number;
  readonly to: number;
}
