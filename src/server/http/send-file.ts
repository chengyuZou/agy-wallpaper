import { Readable } from 'node:stream';
import { inspectMediaFile, openMediaReadStream } from '../../media/index.js';
import { parseHttpRange } from './parse-range.js';

export interface SendFileOptions {
  readonly cacheControl?: string;
}

export interface FileSliceResponseOptions {
  readonly filePath: string;
  // Starting byte offset of the logical file inside filePath (0 for standalone disk files).
  readonly byteOffset: number;
  readonly byteLength: number;
  readonly mimeType: string;
  readonly etag: string;
  readonly cacheControl?: string;
  readonly extraHeaders?: Readonly<Record<string, string>>;
}

// Always revalidate with ETag so updated Steam Workshop assets are picked up without waiting 24h.
const DEFAULT_CACHE_CONTROL = 'no-cache';

// Builds a Web Response for a byte slice of a disk file with ETag/304 negotiation and 206 Range slicing.
export function createFileSliceResponse(
  request: Request,
  options: FileSliceResponseOptions,
): Response {
  const { filePath, byteOffset, byteLength, mimeType, etag, extraHeaders } = options;
  const cacheControl = options.cacheControl ?? DEFAULT_CACHE_CONTROL;
  const rangeHeader = request.headers.get('range');
  const ifNoneMatch = request.headers.get('if-none-match');

  if (!rangeHeader && ifNoneMatch === etag) {
    const notModifiedHeaders = new Headers({
      'Cache-Control': cacheControl,
      ETag: etag,
    });
    if (extraHeaders) {
      for (const [key, value] of Object.entries(extraHeaders)) {
        notModifiedHeaders.set(key, value);
      }
    }
    return new Response(null, {
      status: 304,
      headers: notModifiedHeaders,
    });
  }

  const headers = new Headers({
    'Content-Type': mimeType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': cacheControl,
    ETag: etag,
  });
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      headers.set(key, value);
    }
  }

  let range = null;
  if (rangeHeader) {
    range = parseHttpRange(rangeHeader, byteLength);
    if (!range) {
      return new Response(null, {
        status: 416,
        headers: {
          'Content-Range': `bytes */${byteLength}`,
        },
      });
    }

    headers.set('Content-Range', `bytes ${range.start}-${range.end}/${byteLength}`);
  }

  const contentLength = range ? range.end - range.start + 1 : byteLength;
  headers.set('Content-Length', String(contentLength));

  const status = range ? 206 : 200;
  if (request.method === 'HEAD' || byteLength === 0) {
    return new Response(null, { status, headers });
  }

  const streamRange = range
    ? { start: byteOffset + range.start, end: byteOffset + range.end }
    : { start: byteOffset, end: byteOffset + byteLength - 1 };
  const readStream = openMediaReadStream(filePath, streamRange);
  const webStream = Readable.toWeb(readStream) as ReadableStream<Uint8Array>;

  return new Response(webStream, { status, headers });
}

// Builds a Web Response for a standalone disk file with ETag/304 negotiation and 206 Range slicing.
export async function createDiskFileResponse(
  request: Request,
  filePath: string,
  options: SendFileOptions = {},
): Promise<Response | null> {
  const metadata = await inspectMediaFile(filePath);
  if (!metadata) {
    return null;
  }

  return createFileSliceResponse(request, {
    filePath: metadata.filePath,
    byteOffset: 0,
    byteLength: metadata.sizeBytes,
    mimeType: metadata.mimeType,
    etag: metadata.etag,
    ...(options.cacheControl !== undefined ? { cacheControl: options.cacheControl } : {}),
  });
}
