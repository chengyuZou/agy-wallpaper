import { decompressLz4Block } from './lz4.js';

export type TexPixelFormat = 'rgba8888' | 'dxt5' | 'dxt3' | 'dxt1' | 'rg88' | 'r8';

export const TEX_HEADER_PEEK_BYTES = 256;
export const TEX_FLAG_CLAMP_UV = 0x02;
export const TEX_FLAG_VIDEO_MP4 = 0x20;

const MAX_TEX_DIMENSION = 16384;
const MAX_TEX_PIXELS = 8192 * 8192;
const MAX_TEX_IMAGE_COUNT = 4096;
const MAX_TEX_MIP_COUNT = 64;
const MAX_TEX_PAYLOAD_BYTES = 512 * 1024 * 1024;

const PIXEL_FORMAT_BY_ID: ReadonlyMap<number, TexPixelFormat> = new Map([
  [0, 'rgba8888'],
  [4, 'dxt5'],
  [6, 'dxt3'],
  [7, 'dxt1'],
  [8, 'rg88'],
  [9, 'r8'],
]);

export interface TexHeader {
  readonly pixelFormat: TexPixelFormat;
  readonly flags: number;
  readonly isVideoMp4: boolean;
  // Padded GPU canvas dimensions recorded in TEXI (often power-of-two).
  readonly textureWidth: number;
  readonly textureHeight: number;
  // Visible artwork dimensions inside the top-left of the texture.
  readonly imageWidth: number;
  readonly imageHeight: number;
  // Actual pixel dimensions of the top-level mip0 image.
  readonly mipWidth: number;
  readonly mipHeight: number;
  readonly isLz4: boolean;
  readonly decompressedSize: number;
  // Byte offset and length of mip0 payload relative to the start of the .tex container.
  readonly dataOffset: number;
  readonly byteLength: number;
}

export type DecodedTex =
  | {
      readonly kind: 'video';
      readonly mime: 'video/mp4';
      readonly dataOffset: number;
      readonly byteLength: number;
    }
  | {
      readonly kind: 'encoded-image';
      readonly mime: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
      readonly bytes: Uint8Array;
    }
  | {
      readonly kind: 'texture';
      readonly pixelFormat: TexPixelFormat;
      readonly width: number;
      readonly height: number;
      readonly bytes: Uint8Array;
    };

function readNullTerminatedAscii(
  bytes: Uint8Array,
  offset: number,
  label: string,
): { readonly text: string; readonly nextOffset: number } {
  const limit = Math.min(bytes.length, offset + 64);
  let end = offset;
  while (end < limit && bytes[end] !== 0) {
    end += 1;
  }
  if (end >= limit || bytes[end] !== 0) {
    throw new Error(`Invalid .tex header: unterminated ${label} marker.`);
  }
  return {
    text: Buffer.from(bytes.buffer, bytes.byteOffset + offset, end - offset).toString('ascii'),
    nextOffset: end + 1,
  };
}

function readInt32LE(bytes: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 4 > bytes.length) {
    throw new Error('Unexpected end of .tex header while reading int32.');
  }
  return (
    bytes[offset]! |
    (bytes[offset + 1]! << 8) |
    (bytes[offset + 2]! << 16) |
    (bytes[offset + 3]! << 24)
  );
}

function parseTexbVersionNumber(version: string): number {
  if (!version.startsWith('TEXB')) {
    throw new Error(`Unsupported .tex binary container version: "${version}".`);
  }
  const parsed = Number.parseInt(version.slice(4), 10);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`Malformed .tex binary container version: "${version}".`);
  }
  return parsed;
}

function sniffEmbeddedMime(
  bytes: Uint8Array,
): 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | 'video/mp4' | null {
  if (bytes.length < 8) {
    return null;
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }

  // GIF87a / GIF89a
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return 'image/gif';
  }

  // RIFF....WEBP
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }

  // ISO BMFF MP4 ("ftyp" box at offset 4 with 32-bit big-endian box size in bytes 0..3).
  if (
    bytes.length >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    const boxSize =
      ((bytes[0]! << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!) >>> 0;
    if (boxSize >= 12 && boxSize <= 256) {
      return 'video/mp4';
    }
  }

  return null;
}

function expectedByteLengthForPixelFormat(
  pixelFormat: TexPixelFormat,
  width: number,
  height: number,
): number {
  switch (pixelFormat) {
    case 'rgba8888':
      return width * height * 4;
    case 'rg88':
      return width * height * 2;
    case 'r8':
      return width * height;
    case 'dxt1':
      return Math.ceil(width / 4) * Math.ceil(height / 4) * 8;
    case 'dxt3':
    case 'dxt5':
      return Math.ceil(width / 4) * Math.ceil(height / 4) * 16;
  }
}

// Synchronously parses the first ~256 bytes of a .tex container to locate mip0 and detect embedded MP4 streams
// without loading multi-hundred-MB video payloads into RAM.
export function inspectTexHeader(headBytes: Uint8Array, totalByteLength: number): TexHeader {
  if (totalByteLength < 40) {
    throw new Error(`Invalid .tex container size: ${totalByteLength} bytes.`);
  }

  const texv = readNullTerminatedAscii(headBytes, 0, 'TEXV');
  if (!texv.text.startsWith('TEXV')) {
    throw new Error(`Unsupported .tex header magic: "${texv.text}".`);
  }

  const texi = readNullTerminatedAscii(headBytes, texv.nextOffset, 'TEXI');
  if (!texi.text.startsWith('TEXI')) {
    throw new Error(`Unsupported .tex info magic: "${texi.text}".`);
  }

  let offset = texi.nextOffset;
  const formatId = readInt32LE(headBytes, offset);
  const pixelFormat = PIXEL_FORMAT_BY_ID.get(formatId);
  if (!pixelFormat) {
    throw new Error(`Unsupported .tex pixel format ID: ${formatId}.`);
  }

  const flags = readInt32LE(headBytes, offset + 4);
  const textureWidth = readInt32LE(headBytes, offset + 8);
  const textureHeight = readInt32LE(headBytes, offset + 12);
  const imageWidth = readInt32LE(headBytes, offset + 16);
  const imageHeight = readInt32LE(headBytes, offset + 20);
  // Skip 4-byte reserved metadata field at offset + 24.
  offset += 28;

  const texb = readNullTerminatedAscii(headBytes, offset, 'TEXB');
  const texbVersion = parseTexbVersionNumber(texb.text);
  offset = texb.nextOffset;

  const imageCount = readInt32LE(headBytes, offset);
  offset += 4;
  if (imageCount < 1 || imageCount > MAX_TEX_IMAGE_COUNT) {
    throw new Error(`Invalid .tex image count: ${imageCount}.`);
  }

  // TEXB0003+ adds freeImageFormat (4 bytes); TEXB0004+ adds isVideoMp4 flag (4 bytes).
  if (texbVersion >= 3) {
    offset += 4;
  }
  const isVideoFlagInHeader = texbVersion >= 4 ? readInt32LE(headBytes, offset) === 1 : false;
  if (texbVersion >= 4) {
    offset += 4;
  }

  const mipCount = readInt32LE(headBytes, offset);
  offset += 4;
  if (mipCount < 1 || mipCount > MAX_TEX_MIP_COUNT) {
    throw new Error(`Invalid .tex mipmap count: ${mipCount}.`);
  }

  const mipWidth = readInt32LE(headBytes, offset);
  const mipHeight = readInt32LE(headBytes, offset + 4);
  const isLz4 = texbVersion >= 2 ? readInt32LE(headBytes, offset + 8) === 1 : false;
  const decompressedSize = texbVersion >= 2 ? readInt32LE(headBytes, offset + 12) : 0;
  const byteLength = readInt32LE(headBytes, texbVersion >= 2 ? offset + 16 : offset + 8);
  const dataOffset = offset + (texbVersion >= 2 ? 20 : 12);

  if (
    byteLength < 0 ||
    byteLength > MAX_TEX_PAYLOAD_BYTES ||
    dataOffset + byteLength > totalByteLength
  ) {
    throw new Error(
      `Invalid .tex mip0 bounds (offset=${dataOffset}, bytes=${byteLength}, total=${totalByteLength}).`,
    );
  }

  let isVideoMp4 = isVideoFlagInHeader || (flags & TEX_FLAG_VIDEO_MP4) !== 0;
  if (!isVideoMp4 && !isLz4 && byteLength >= 12 && dataOffset + 12 <= headBytes.length) {
    const probeEnd = Math.min(headBytes.length, dataOffset + 16);
    if (sniffEmbeddedMime(headBytes.subarray(dataOffset, probeEnd)) === 'video/mp4') {
      isVideoMp4 = true;
    }
  }

  return {
    pixelFormat,
    flags,
    isVideoMp4,
    textureWidth,
    textureHeight,
    imageWidth,
    imageHeight,
    mipWidth,
    mipHeight,
    isLz4,
    decompressedSize,
    dataOffset,
    byteLength,
  };
}

// Decodes the mip0 payload slice described by header (LZ4 decompression + embedded image/video sniffing).
export function decodeTexMip(header: TexHeader, rawMipBytes: Uint8Array): DecodedTex {
  if (rawMipBytes.length !== header.byteLength) {
    throw new Error(
      `Expected ${header.byteLength} bytes for .tex mip0 payload, got ${rawMipBytes.length}.`,
    );
  }

  if (header.isVideoMp4) {
    return {
      kind: 'video',
      mime: 'video/mp4',
      dataOffset: header.dataOffset,
      byteLength: header.byteLength,
    };
  }

  const payload =
    header.isLz4 && header.decompressedSize > 0
      ? decompressLz4Block(rawMipBytes, header.decompressedSize)
      : rawMipBytes;

  const embeddedMime = sniffEmbeddedMime(payload);
  if (embeddedMime === 'video/mp4') {
    return {
      kind: 'video',
      mime: 'video/mp4',
      dataOffset: header.dataOffset,
      byteLength: header.byteLength,
    };
  }

  if (embeddedMime !== null) {
    return {
      kind: 'encoded-image',
      mime: embeddedMime,
      bytes: payload,
    };
  }

  if (
    header.mipWidth <= 0 ||
    header.mipHeight <= 0 ||
    header.mipWidth > MAX_TEX_DIMENSION ||
    header.mipHeight > MAX_TEX_DIMENSION ||
    header.mipWidth * header.mipHeight > MAX_TEX_PIXELS
  ) {
    throw new Error(`Invalid .tex mip0 dimensions: ${header.mipWidth}x${header.mipHeight}.`);
  }

  const expectedBytes = expectedByteLengthForPixelFormat(
    header.pixelFormat,
    header.mipWidth,
    header.mipHeight,
  );
  if (payload.length < expectedBytes) {
    throw new Error(
      `Truncated ${header.pixelFormat} texture data: got ${payload.length} bytes, expected at least ${expectedBytes}.`,
    );
  }

  return {
    kind: 'texture',
    pixelFormat: header.pixelFormat,
    width: header.mipWidth,
    height: header.mipHeight,
    bytes: payload.length === expectedBytes ? payload : payload.subarray(0, expectedBytes),
  };
}
