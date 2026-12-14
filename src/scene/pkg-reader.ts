import { createReadStream } from 'node:fs';
import type { ReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';

const HEADER_CHUNK_BYTES = 64 * 1024;
const MAX_MAGIC_LENGTH = 32;
const MAX_FILE_COUNT = 200_000;
const MAX_FILE_PATH_LENGTH = 4096;
const MAX_PKG_FILE_BYTES = 512 * 1024 * 1024;

export interface PkgFile {
  // Forward-slash normalized path inside the .pkg archive (preserves original casing).
  readonly path: string;
  // Absolute byte offset inside the .pkg file on disk where this file's payload starts.
  readonly byteOffset: number;
  // Byte length of this file's payload inside the .pkg file.
  readonly byteLength: number;
}

export interface PkgReader {
  // Package format header string (e.g. "PKGV0024").
  readonly formatVersion: string;
  // Resolved absolute path to the .pkg file on disk.
  readonly pkgFilePath: string;
  // Absolute byte offset in the .pkg file where the payload data section begins.
  readonly dataBaseOffset: number;
  // Lowercase forward-slash path -> PkgFile metadata; JS Map preserves archive insertion order.
  readonly files: ReadonlyMap<string, PkgFile>;
  findFile(relativePath: string): PkgFile | null;
  readFile(file: PkgFile): Promise<Buffer>;
  createFileReadStream(
    file: PkgFile,
    range?: { readonly start?: number; readonly end?: number },
  ): ReadStream;
}

function normalizePkgPath(rawPath: string): string {
  return rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
}

async function readExactBytes(
  handle: FileHandle,
  target: Buffer,
  byteCount: number,
  fileOffset: number,
  label: string,
): Promise<void> {
  let totalRead = 0;

  while (totalRead < byteCount) {
    const { bytesRead } = await handle.read(
      target,
      totalRead,
      byteCount - totalRead,
      fileOffset + totalRead,
    );
    if (bytesRead <= 0) {
      throw new Error(`Unexpected EOF while reading ${label}.`);
    }
    totalRead += bytesRead;
  }
}

// Parses a PKGV archive's directory table once and returns a stateless reader.
// Each readFile() call opens and closes its own handle so the .pkg file is never held locked on Windows.
export async function openPkgReader(pkgFilePath: string): Promise<PkgReader> {
  const resolvedPath = path.resolve(pkgFilePath);
  const handle = await open(resolvedPath, 'r');

  let formatVersion: string;
  let dataBaseOffset: number;
  let fileSizeBytes: number;
  const files = new Map<string, PkgFile>();

  try {
    const fileStats = await handle.stat();
    if (!fileStats.isFile() || fileStats.size < 12) {
      throw new Error(`Invalid scene package file: "${resolvedPath}".`);
    }
    fileSizeBytes = fileStats.size;

    const initialSize = Math.min(fileSizeBytes, HEADER_CHUNK_BYTES);
    let buffer = Buffer.allocUnsafe(initialSize);
    await readExactBytes(handle, buffer, initialSize, 0, `PKGV header in "${resolvedPath}"`);

    let offset = 0;

    // Appends more bytes from the file when an unusually large directory table exceeds 64 KB.
    // buffer always stays aligned to file byte 0 so offset directly tracks the absolute file position.
    const ensureBytes = async (neededBytes: number): Promise<void> => {
      const requiredLength = offset + neededBytes;
      if (requiredLength <= buffer.length) {
        return;
      }
      if (requiredLength > fileSizeBytes) {
        throw new Error(`Unexpected end of PKGV header in "${resolvedPath}".`);
      }

      const growBytes = Math.min(
        fileSizeBytes - buffer.length,
        Math.max(HEADER_CHUNK_BYTES, requiredLength - buffer.length),
      );
      const extra = Buffer.allocUnsafe(growBytes);
      await readExactBytes(
        handle,
        extra,
        growBytes,
        buffer.length,
        `PKGV header continuation in "${resolvedPath}"`,
      );
      buffer = Buffer.concat([buffer, extra]);
    };

    await ensureBytes(4);
    const magicLength = buffer.readInt32LE(offset);
    offset += 4;
    if (magicLength < 0 || magicLength > MAX_MAGIC_LENGTH) {
      throw new Error(`Invalid PKGV magic length (${magicLength}) in "${resolvedPath}".`);
    }

    await ensureBytes(magicLength);
    formatVersion = buffer.toString('utf8', offset, offset + magicLength);
    offset += magicLength;
    if (!formatVersion.startsWith('PKGV')) {
      throw new Error(`Unsupported package header "${formatVersion}" in "${resolvedPath}".`);
    }

    await ensureBytes(4);
    const fileCount = buffer.readInt32LE(offset);
    offset += 4;
    if (fileCount < 0 || fileCount > MAX_FILE_COUNT) {
      throw new Error(`Invalid PKGV file count (${fileCount}) in "${resolvedPath}".`);
    }

    const rawFiles: Array<{
      readonly path: string;
      readonly relativeOffset: number;
      readonly byteLength: number;
    }> = [];

    for (let index = 0; index < fileCount; index += 1) {
      await ensureBytes(4);
      const pathLength = buffer.readInt32LE(offset);
      offset += 4;
      if (pathLength < 0 || pathLength > MAX_FILE_PATH_LENGTH) {
        throw new Error(`Invalid PKGV file path length (${pathLength}) in "${resolvedPath}".`);
      }

      await ensureBytes(pathLength + 8);
      const rawPath = buffer.toString('utf8', offset, offset + pathLength);
      offset += pathLength;

      const relativeOffset = buffer.readUInt32LE(offset);
      offset += 4;
      const byteLength = buffer.readUInt32LE(offset);
      offset += 4;

      if (byteLength > MAX_PKG_FILE_BYTES) {
        throw new Error(`PKGV file "${rawPath}" exceeds size limit (${byteLength} bytes).`);
      }

      rawFiles.push({
        path: normalizePkgPath(rawPath),
        relativeOffset,
        byteLength,
      });
    }

    dataBaseOffset = offset;

    for (const rawFile of rawFiles) {
      const byteOffset = dataBaseOffset + rawFile.relativeOffset;
      if (byteOffset < dataBaseOffset || byteOffset + rawFile.byteLength > fileSizeBytes) {
        throw new Error(`PKGV file "${rawFile.path}" points past EOF in "${resolvedPath}".`);
      }

      const pkgFile: PkgFile = {
        path: rawFile.path,
        byteOffset,
        byteLength: rawFile.byteLength,
      };
      files.set(pkgFile.path.toLowerCase(), pkgFile);
    }
  } finally {
    await handle.close();
  }

  function findFile(relativePath: string): PkgFile | null {
    const normalized = normalizePkgPath(relativePath);
    if (!normalized) {
      return null;
    }
    return files.get(normalized.toLowerCase()) ?? null;
  }

  async function readFile(file: PkgFile): Promise<Buffer> {
    if (file.byteLength < 0 || file.byteLength > MAX_PKG_FILE_BYTES) {
      throw new Error(`Invalid PKGV file byte length: ${file.byteLength}`);
    }
    if (file.byteOffset < dataBaseOffset || file.byteOffset + file.byteLength > fileSizeBytes) {
      throw new Error(`PKGV file "${file.path}" slice is out of bounds.`);
    }
    if (file.byteLength === 0) {
      return Buffer.alloc(0);
    }

    const readHandle = await open(resolvedPath, 'r');
    try {
      const output = Buffer.allocUnsafe(file.byteLength);
      await readExactBytes(
        readHandle,
        output,
        file.byteLength,
        file.byteOffset,
        `"${file.path}" from "${resolvedPath}"`,
      );
      return output;
    } finally {
      await readHandle.close();
    }
  }

  function createFileReadStream(
    file: PkgFile,
    range?: { readonly start?: number; readonly end?: number },
  ): ReadStream {
    if (file.byteLength <= 0) {
      throw new RangeError(`Cannot stream empty PKGV file "${file.path}".`);
    }

    const start = range?.start ?? 0;
    const end = range?.end ?? file.byteLength - 1;
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end < start ||
      end >= file.byteLength
    ) {
      throw new RangeError(
        `Invalid byte range [${start}, ${end}] for PKGV file "${file.path}" (${file.byteLength} bytes).`,
      );
    }

    return createReadStream(resolvedPath, {
      start: file.byteOffset + start,
      end: file.byteOffset + end,
    });
  }

  return {
    formatVersion,
    pkgFilePath: resolvedPath,
    dataBaseOffset,
    files,
    findFile,
    readFile,
    createFileReadStream,
  };
}
