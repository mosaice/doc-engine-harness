import type { ResolvedFontStyle, TextMeasurer } from "../src/l8-layout/index.ts";
import { toCssFontString } from "../src/l8-layout/index.ts";

export type MeasureTextBackend = (fontCss: string, text: string) => number;

export interface CanvasTextMeasurerOptions {
  /** Optional measurement backend (e.g. headless test stub or injected 2D canvas wrapper). */
  readonly backend?: MeasureTextBackend;
  /** Maximum entries retained per cache map before FIFO eviction (default: 4096). */
  readonly maxCacheEntries?: number;
  /** Automatically hook `document.fonts.ready` to bump font epoch and clear cache (default: true). */
  readonly autoHookDocumentFonts?: boolean;
  /** Optional callback invoked when `document.fonts.ready` resolves and bumps the epoch. */
  readonly onFontReady?: () => void;
}

const DEFAULT_MAX_CACHE_ENTRIES = 4096;

export function formatCanonicalFontCss(style: ResolvedFontStyle): string {
  return toCssFontString(style);
}

function fallbackDeterministicMeasure(fontCss: string, text: string): number {
  const bold = fontCss.includes(" 700 ");
  const sizeMatch = /(\d+(?:\.\d+)?)px/.exec(fontCss);
  const sizePx = sizeMatch ? Number(sizeMatch[1]) : 14;
  const scale = sizePx / 14;
  let width = 0;
  for (let i = 0; i < text.length; i += 1) {
    const cp = text.codePointAt(i);
    if (cp === undefined) break;
    if (cp > 0xffff) i += 1;
    const base = cp > 0x2e7f ? 14 : 8;
    width += base * scale * (bold ? 1.06 : 1);
  }
  return width;
}

function createDefaultCanvasBackend(): MeasureTextBackend {
  let ctx: CanvasRenderingContext2D | null = null;
  let initialized = false;

  return (fontCss: string, text: string): number => {
    if (!initialized) {
      initialized = true;
      if (typeof document !== "undefined" && typeof document.createElement === "function") {
        const canvas = document.createElement("canvas");
        ctx = canvas.getContext("2d");
      }
    }
    if (ctx) {
      ctx.font = fontCss;
      return ctx.measureText(text).width;
    }
    return fallbackDeterministicMeasure(fontCss, text);
  };
}

function setBoundedMap<K, V>(map: Map<K, V>, key: K, value: V, maxEntries: number): void {
  if (map.size >= maxEntries && !map.has(key)) {
    const oldest = map.keys().next();
    if (!oldest.done) {
      map.delete(oldest.value);
    }
  }
  map.set(key, value);
}

/**
 * Browser 2D Canvas `HostTextMeasurer` with bounded prefix/width caching,
 * UTF-16 surrogate-pair safety (never splits surrogate pairs into U+FFFD),
 * monotonic non-decreasing prefix widths, and `document.fonts.ready` epoch invalidation.
 */
export class CanvasTextMeasurer implements TextMeasurer {
  private epoch = 1;
  private readonly backend: MeasureTextBackend;
  private readonly maxCacheEntries: number;
  private readonly widthCache = new Map<string, number>();
  private readonly prefixCache = new Map<string, readonly number[]>();
  private readonly onFontReady: (() => void) | undefined;
  private disposed = false;

  public constructor(options: CanvasTextMeasurerOptions = {}) {
    this.backend = options.backend ?? createDefaultCanvasBackend();
    this.maxCacheEntries = Math.max(16, options.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES);
    this.onFontReady = options.onFontReady;

    const shouldHookFonts = options.autoHookDocumentFonts ?? true;
    if (shouldHookFonts && typeof document !== "undefined" && document.fonts?.ready) {
      void document.fonts.ready
        .then(() => {
          if (this.disposed) return;
          this.bumpFontEpoch();
          this.onFontReady?.();
        })
        .catch(() => {
          // Ignore font readiness rejections in restricted contexts.
        });
    }
  }

  public get measurerId(): string {
    return `canvas-measurer-v${this.epoch}`;
  }

  public getCacheStats(): { readonly widthEntries: number; readonly prefixEntries: number } {
    return {
      widthEntries: this.widthCache.size,
      prefixEntries: this.prefixCache.size,
    };
  }

  public bumpFontEpoch(): string {
    this.epoch += 1;
    this.widthCache.clear();
    this.prefixCache.clear();
    return this.measurerId;
  }

  public dispose(): void {
    this.disposed = true;
    this.widthCache.clear();
    this.prefixCache.clear();
  }

  public measureWidth(text: string, style: ResolvedFontStyle): number {
    if (text.length === 0) return 0;
    const fontCss = formatCanonicalFontCss(style);
    const key = `${fontCss}\0${text}`;
    const cached = this.widthCache.get(key);
    if (cached !== undefined) return cached;

    const cachedPrefixes = this.prefixCache.get(key);
    if (cachedPrefixes !== undefined) {
      const fullWidth = cachedPrefixes[text.length] ?? 0;
      setBoundedMap(this.widthCache, key, fullWidth, this.maxCacheEntries);
      return fullWidth;
    }

    const raw = this.backend(fontCss, text);
    const width = Number.isFinite(raw) && raw > 0 ? raw : 0;
    setBoundedMap(this.widthCache, key, width, this.maxCacheEntries);
    return width;
  }

  public measurePrefixes(text: string, style: ResolvedFontStyle): readonly number[] {
    if (text.length === 0) return [0];
    const fontCss = formatCanonicalFontCss(style);
    const key = `${fontCss}\0${text}`;
    const cached = this.prefixCache.get(key);
    if (cached !== undefined) return cached;

    const prefixes: number[] = new Array<number>(text.length + 1);
    prefixes[0] = 0;

    let prevWidth = 0;
    let i = 0;
    while (i < text.length) {
      const cp = text.codePointAt(i);
      const isSurrogatePair = cp !== undefined && cp > 0xffff;
      if (isSurrogatePair) {
        // Low-surrogate index is (i + 1): never slice between high and low surrogates.
        const lowIndex = i + 1;
        prefixes[lowIndex] = prevWidth;
        const end = i + 2;
        const raw = this.backend(fontCss, text.slice(0, end));
        const clamped = Number.isFinite(raw) && raw > prevWidth ? raw : prevWidth;
        prefixes[end] = clamped;
        prevWidth = clamped;
        i = end;
      } else {
        const end = i + 1;
        const raw = this.backend(fontCss, text.slice(0, end));
        const clamped = Number.isFinite(raw) && raw > prevWidth ? raw : prevWidth;
        prefixes[end] = clamped;
        prevWidth = clamped;
        i = end;
      }
    }

    setBoundedMap(this.prefixCache, key, prefixes, this.maxCacheEntries);
    setBoundedMap(this.widthCache, key, prevWidth, this.maxCacheEntries);
    return prefixes;
  }
}
