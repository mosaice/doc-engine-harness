import type { Utf8ByteOffset, Utf16Offset } from "../l0-model/index.ts";

export function asUtf8ByteOffset(bytes: number): Utf8ByteOffset {
  if (!Number.isInteger(bytes) || bytes < 0) {
    throw new RangeError(`Invalid UTF-8 byte offset: ${bytes}`);
  }
  return bytes as Utf8ByteOffset;
}

export function asUtf16Offset(units: number): Utf16Offset {
  if (!Number.isInteger(units) || units < 0) {
    throw new RangeError(`Invalid UTF-16 code-unit offset: ${units}`);
  }
  return units as Utf16Offset;
}

function utf8ByteLengthOfCodePoint(cp: number): number {
  if (cp <= 0x7f) return 1;
  if (cp <= 0x7ff) return 2;
  if (cp <= 0xffff) return 3;
  return 4;
}

/**
 * Single-point FFI boundary converter: UTF-8 byte offset -> JS UTF-16 code-unit offset.
 * Prevents Case #04 ("前文" = 6 UTF-8 bytes vs 2 UTF-16 code units) and uses Branded Types
 * so callers cannot accidentally convert twice!
 */
export function utf16OffsetFromUtf8Bytes(
  text: string,
  targetByteOffset: Utf8ByteOffset,
): Utf16Offset {
  let bytes = 0;
  let utf16 = 0;

  while (utf16 < text.length && bytes < targetByteOffset) {
    const cp = text.codePointAt(utf16)!;
    const stepBytes = utf8ByteLengthOfCodePoint(cp);
    const stepUnits = cp > 0xffff ? 2 : 1;
    if (bytes + stepBytes > targetByteOffset) {
      throw new RangeError(
        `UTF-8 byte offset ${targetByteOffset} splits a multi-byte UTF-8 sequence at byte ${bytes}.`,
      );
    }
    bytes += stepBytes;
    utf16 += stepUnits;
  }

  if (bytes !== targetByteOffset) {
    throw new RangeError(
      `UTF-8 byte offset ${targetByteOffset} exceeds string byte length ${bytes}.`,
    );
  }
  return utf16 as Utf16Offset;
}

export function utf8BytesFromUtf16Offset(text: string, targetUtf16: Utf16Offset): Utf8ByteOffset {
  if (targetUtf16 > text.length) {
    throw new RangeError(`UTF-16 offset ${targetUtf16} exceeds string length ${text.length}.`);
  }
  let bytes = 0;
  let utf16 = 0;
  while (utf16 < targetUtf16) {
    const cp = text.codePointAt(utf16)!;
    const stepUnits = cp > 0xffff ? 2 : 1;
    if (utf16 + stepUnits > targetUtf16) {
      throw new RangeError(
        `UTF-16 offset ${targetUtf16} splits a surrogate pair at index ${utf16}.`,
      );
    }
    bytes += utf8ByteLengthOfCodePoint(cp);
    utf16 += stepUnits;
  }
  return bytes as Utf8ByteOffset;
}
