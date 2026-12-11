import type { ByteRange } from '../../media/index.js';

export const DEFAULT_MAX_RANGE_CHUNK_BYTES = 4 * 1024 * 1024;

// Parses a single HTTP "bytes=" Range header into inclusive 0-based byte offsets.
// Open-ended ranges ("bytes=0-") are capped to maxChunkBytes so large videos stream incrementally.
export function parseHttpRange(
  headerValue: string,
  fileSizeBytes: number,
  maxChunkBytes: number = DEFAULT_MAX_RANGE_CHUNK_BYTES,
): ByteRange | null {
  if (fileSizeBytes <= 0) {
    return null;
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(headerValue.trim());
  if (!match) {
    return null;
  }

  const rawStart = match[1] ?? '';
  const rawEnd = match[2] ?? '';
  if (!rawStart && !rawEnd) {
    return null;
  }

  let start: number;
  let end: number;

  if (!rawStart) {
    // Suffix range: "bytes=-500" requests the final 500 bytes of the file.
    const suffixLength = Number(rawEnd);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
      return null;
    }

    start = Math.max(0, fileSizeBytes - suffixLength);
    end = fileSizeBytes - 1;
  } else {
    start = Number(rawStart);
    if (!Number.isSafeInteger(start) || start < 0 || start >= fileSizeBytes) {
      return null;
    }

    if (rawEnd) {
      const requestedEnd = Number(rawEnd);
      if (!Number.isSafeInteger(requestedEnd) || requestedEnd < start) {
        return null;
      }

      end = Math.min(requestedEnd, fileSizeBytes - 1);
    } else if (maxChunkBytes > 0) {
      end = Math.min(fileSizeBytes - 1, start + maxChunkBytes - 1);
    } else {
      end = fileSizeBytes - 1;
    }
  }

  return { start, end };
}
