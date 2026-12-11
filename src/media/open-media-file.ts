import { createReadStream } from 'node:fs';
import type { ReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { getMediaMimeType } from './mime-types.js';

export const DEFAULT_STREAM_HIGH_WATER_MARK_BYTES = 256 * 1024;

export interface ByteRange {
  // Inclusive 0-based byte offsets matching Node createReadStream and HTTP Content-Range.
  readonly start: number;
  readonly end: number;
}

export interface MediaFileMetadata {
  readonly filePath: string;
  readonly sizeBytes: number;
  readonly mtimeMs: number;
  readonly etag: string;
  readonly mimeType: string;
}

function getErrorCode(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }

  return undefined;
}

export async function inspectMediaFile(filePath: string): Promise<MediaFileMetadata | null> {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) {
      return null;
    }

    return {
      filePath,
      sizeBytes: info.size,
      mtimeMs: info.mtimeMs,
      etag: `W/"${info.size}-${Math.trunc(info.mtimeMs)}"`,
      mimeType: getMediaMimeType(filePath),
    };
  } catch (error) {
    const code = getErrorCode(error);
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      console.warn(`[agy-wallpaper] Failed to inspect media file "${filePath}":`, error);
    }

    return null;
  }
}

export function openMediaReadStream(
  filePath: string,
  range?: ByteRange,
  highWaterMarkBytes: number = DEFAULT_STREAM_HIGH_WATER_MARK_BYTES,
): ReadStream {
  if (range) {
    if (
      !Number.isSafeInteger(range.start) ||
      !Number.isSafeInteger(range.end) ||
      range.start < 0 ||
      range.end < range.start
    ) {
      throw new Error(`Invalid byte range: ${range.start}-${range.end}`);
    }

    return createReadStream(filePath, {
      start: range.start,
      end: range.end,
      highWaterMark: highWaterMarkBytes,
    });
  }

  return createReadStream(filePath, {
    highWaterMark: highWaterMarkBytes,
  });
}
