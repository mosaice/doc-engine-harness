import zlib from "node:zlib";

/**
 * Minimal, dependency-free PNG decoder for composited-screen verification in Playwright tests.
 * Node-only (uses `node:zlib`); NEVER imported by `src/`, `host/` or `workbench/`.
 * Supports 8-bit non-interlaced RGB / RGBA PNGs (what Chromium's `page.screenshot` emits).
 */
export interface DecodedPng {
  readonly width: number;
  readonly height: number;
  /** RGBA, 4 bytes per pixel, top-left origin. */
  readonly data: Uint8Array;
}

export interface CompositedInkStats {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly sampledPixels: number;
  /** Opaque pixels darker than luminance 140 (text ink, dark strokes). */
  readonly darkPixels: number;
  readonly darkRatio: number;
  /** Opaque near-white paper pixels (luminance > 240). */
  readonly lightPixels: number;
  readonly lightRatio: number;
  /** Saturated colored pixels (max-min channel spread > 70) — overlay strokes / highlights. */
  readonly vividPixels: number;
  readonly vividRatio: number;
}

export interface CompositedDiffStats {
  readonly comparedPixels: number;
  readonly changedPixels: number;
  readonly changedRatio: number;
}

export interface CompositedRgbColorStats {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly sampledPixels: number;
  /** Default neutral dark text ink pixels (lum < 140 and low RGB chroma spread <= 45). */
  readonly neutralDarkPixels: number;
  /** Red-dominant ink pixels (e.g. #dc2626: R > 120, R - G > 55, R - B > 55). */
  readonly redDominantPixels: number;
  /** Blue-dominant ink pixels (e.g. #2563eb: B > 120, B - R > 55, B - G > 35). */
  readonly blueDominantPixels: number;
  /** Green-dominant ink pixels (e.g. #16a34a: G > 100, G - R > 45, G - B > 30). */
  readonly greenDominantPixels: number;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function decodePng(buffer: Buffer): DecodedPng {
  if (buffer.length < 8) throw new Error("PNG buffer too short");
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (buffer[i] !== PNG_SIGNATURE[i]) throw new Error("Buffer is not a PNG (bad signature)");
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatChunks: Buffer[] = [];

  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    offset += 4;
    const type = buffer.toString("ascii", offset, offset + 4);
    offset += 4;
    const data = buffer.subarray(offset, offset + length);
    offset += length + 4; // skip CRC
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8] ?? 0;
      colorType = data[9] ?? 0;
      interlace = data[12] ?? 0;
    } else if (type === "IDAT") {
      idatChunks.push(data);
    } else if (type === "IEND") {
      break;
    }
  }

  if (width <= 0 || height <= 0) throw new Error("PNG missing IHDR dimensions");
  if (bitDepth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(
      `Unsupported PNG format (bitDepth=${bitDepth}, colorType=${colorType}, interlace=${interlace})`,
    );
  }

  const channels = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const stride = width * channels;
  const out = new Uint8Array(width * height * 4);
  let prev = new Uint8Array(stride);
  let cur = new Uint8Array(stride);
  let pos = 0;

  for (let y = 0; y < height; y += 1) {
    const filter = raw[pos] ?? 0;
    pos += 1;
    for (let x = 0; x < stride; x += 1) {
      const rawByte = raw[pos + x] ?? 0;
      const left = x >= channels ? (cur[x - channels] ?? 0) : 0;
      const up = prev[x] ?? 0;
      const upLeft = x >= channels ? (prev[x - channels] ?? 0) : 0;
      let value: number;
      switch (filter) {
        case 0:
          value = rawByte;
          break;
        case 1:
          value = rawByte + left;
          break;
        case 2:
          value = rawByte + up;
          break;
        case 3:
          value = rawByte + Math.floor((left + up) / 2);
          break;
        case 4:
          value = rawByte + paethPredictor(left, up, upLeft);
          break;
        default:
          throw new Error(`Unknown PNG filter type ${filter}`);
      }
      cur[x] = value & 0xff;
    }
    pos += stride;

    for (let x = 0; x < width; x += 1) {
      const src = x * channels;
      const dst = (y * width + x) * 4;
      out[dst] = cur[src] ?? 0;
      out[dst + 1] = cur[src + 1] ?? 0;
      out[dst + 2] = cur[src + 2] ?? 0;
      out[dst + 3] = channels === 4 ? (cur[src + 3] ?? 255) : 255;
    }

    const swap = prev;
    prev = cur;
    cur = swap;
  }

  return { width, height, data: out };
}

const round4 = (value: number): number => Math.round(value * 10000) / 10000;

/** Measures ink / paper / vivid pixel ratios on a real composited screenshot PNG. */
export function measureCompositedInk(png: Buffer): CompositedInkStats {
  const img = decodePng(png);
  let sampledPixels = 0;
  let darkPixels = 0;
  let lightPixels = 0;
  let vividPixels = 0;

  for (let i = 0; i < img.data.length; i += 4) {
    const r = img.data[i] ?? 0;
    const g = img.data[i + 1] ?? 0;
    const b = img.data[i + 2] ?? 0;
    const a = img.data[i + 3] ?? 0;
    if (a < 128) continue;
    sampledPixels += 1;
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    if (lum < 140) darkPixels += 1;
    if (lum > 240) lightPixels += 1;
    const spread = Math.max(r, g, b) - Math.min(r, g, b);
    if (spread > 70) vividPixels += 1;
  }

  return {
    widthPx: img.width,
    heightPx: img.height,
    sampledPixels,
    darkPixels,
    darkRatio: sampledPixels > 0 ? round4(darkPixels / sampledPixels) : 0,
    lightPixels,
    lightRatio: sampledPixels > 0 ? round4(lightPixels / sampledPixels) : 0,
    vividPixels,
    vividRatio: sampledPixels > 0 ? round4(vividPixels / sampledPixels) : 0,
  };
}

/** Counts pixels whose RGB channels changed by more than `channelDelta` between two screenshots. */
export function countChangedPixels(
  pngA: Buffer,
  pngB: Buffer,
  channelDelta = 24,
): CompositedDiffStats {
  const a = decodePng(pngA);
  const b = decodePng(pngB);
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error(
      `Cannot diff screenshots of different sizes (${a.width}x${a.height} vs ${b.width}x${b.height})`,
    );
  }
  let comparedPixels = 0;
  let changedPixels = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    comparedPixels += 1;
    const dr = Math.abs((a.data[i] ?? 0) - (b.data[i] ?? 0));
    const dg = Math.abs((a.data[i + 1] ?? 0) - (b.data[i + 1] ?? 0));
    const db = Math.abs((a.data[i + 2] ?? 0) - (b.data[i + 2] ?? 0));
    if (Math.max(dr, dg, db) > channelDelta) changedPixels += 1;
  }
  return {
    comparedPixels,
    changedPixels,
    changedRatio: comparedPixels > 0 ? round4(changedPixels / comparedPixels) : 0,
  };
}

/** Measures neutral dark ink vs. red/blue/green dominant RGB pixels on a composited screenshot PNG. */
export function measureCompositedRgbChannels(png: Buffer): CompositedRgbColorStats {
  const img = decodePng(png);
  let sampledPixels = 0;
  let neutralDarkPixels = 0;
  let redDominantPixels = 0;
  let blueDominantPixels = 0;
  let greenDominantPixels = 0;

  for (let i = 0; i < img.data.length; i += 4) {
    const r = img.data[i] ?? 0;
    const g = img.data[i + 1] ?? 0;
    const b = img.data[i + 2] ?? 0;
    const a = img.data[i + 3] ?? 0;
    if (a < 128) continue;
    sampledPixels += 1;
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const spread = Math.max(r, g, b) - Math.min(r, g, b);
    if (lum < 140 && spread <= 45) neutralDarkPixels += 1;
    if (r > 120 && r - g > 55 && r - b > 55) redDominantPixels += 1;
    if (b > 120 && b - r > 55 && b - g > 35) blueDominantPixels += 1;
    if (g > 100 && g - r > 45 && g - b > 30) greenDominantPixels += 1;
  }

  return {
    widthPx: img.width,
    heightPx: img.height,
    sampledPixels,
    neutralDarkPixels,
    redDominantPixels,
    blueDominantPixels,
    greenDominantPixels,
  };
}
