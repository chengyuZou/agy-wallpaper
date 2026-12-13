import { createReadStream } from 'node:fs';
import type { ReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { getErrorCode } from '../platform/fs-helpers.js';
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

// Expects a validated ByteRange (for example, from parseHttpRange) when slicing a file.
export function openMediaReadStream(
  filePath: string,
  range?: ByteRange,
  highWaterMarkBytes: number = DEFAULT_STREAM_HIGH_WATER_MARK_BYTES,
): ReadStream {
  if (range) {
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
