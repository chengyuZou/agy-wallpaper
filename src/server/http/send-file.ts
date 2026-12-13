import { Readable } from 'node:stream';
import { inspectMediaFile, openMediaReadStream } from '../../media/index.js';
import { parseHttpRange } from './parse-range.js';

export interface SendFileOptions {
  readonly cacheControl?: string;
}

// Always revalidate with ETag so updated Steam Workshop assets are picked up without waiting 24h.
const DEFAULT_CACHE_CONTROL = 'no-cache';

// Builds a Web Response for a disk file with ETag/304 negotiation and 206 Range slicing.
export async function createDiskFileResponse(
  request: Request,
  filePath: string,
  options: SendFileOptions = {},
): Promise<Response | null> {
  const metadata = await inspectMediaFile(filePath);
  if (!metadata) {
    return null;
  }

  const cacheControl = options.cacheControl ?? DEFAULT_CACHE_CONTROL;
  const rangeHeader = request.headers.get('range');
  const ifNoneMatch = request.headers.get('if-none-match');

  if (!rangeHeader && ifNoneMatch === metadata.etag) {
    return new Response(null, {
      status: 304,
      headers: {
        'Cache-Control': cacheControl,
        ETag: metadata.etag,
      },
    });
  }

  const headers = new Headers({
    'Content-Type': metadata.mimeType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': cacheControl,
    ETag: metadata.etag,
  });

  let range = null;
  if (rangeHeader) {
    range = parseHttpRange(rangeHeader, metadata.sizeBytes);
    if (!range) {
      return new Response(null, {
        status: 416,
        headers: {
          'Content-Range': `bytes */${metadata.sizeBytes}`,
        },
      });
    }

    headers.set('Content-Range', `bytes ${range.start}-${range.end}/${metadata.sizeBytes}`);
  }

  const contentLength = range ? range.end - range.start + 1 : metadata.sizeBytes;
  headers.set('Content-Length', String(contentLength));

  const status = range ? 206 : 200;
  if (request.method === 'HEAD' || metadata.sizeBytes === 0) {
    return new Response(null, { status, headers });
  }

  const readStream = openMediaReadStream(metadata.filePath, range ?? undefined);
  const webStream = Readable.toWeb(readStream) as ReadableStream<Uint8Array>;

  return new Response(webStream, { status, headers });
}
