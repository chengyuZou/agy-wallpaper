import { describe, expect, it } from 'vitest';
import {
  TEX_FLAG_VIDEO_MP4,
  TEX_HEADER_PEEK_BYTES,
  decodeTexMip,
  inspectTexHeader,
} from '../../../src/wallpapers/scene/index.js';

interface BuildTexOptions {
  readonly formatId: number;
  readonly flags?: number;
  readonly textureWidth: number;
  readonly textureHeight: number;
  readonly imageWidth?: number;
  readonly imageHeight?: number;
  readonly texbVersion?: 'TEXB0001' | 'TEXB0002' | 'TEXB0003' | 'TEXB0004';
  readonly isVideoMp4Flag?: boolean;
  readonly mipWidth?: number;
  readonly mipHeight?: number;
  readonly isLz4?: boolean;
  readonly decompressedSize?: number;
  readonly payload: Uint8Array;
}

function buildSyntheticTex(options: BuildTexOptions): Buffer {
  const chunks: Buffer[] = [];
  const pushMarker = (marker: string) => chunks.push(Buffer.from(`${marker}\0`, 'ascii'));
  const pushInt32 = (value: number) => {
    const buf = Buffer.alloc(4);
    buf.writeInt32LE(value, 0);
    chunks.push(buf);
  };

  pushMarker('TEXV0005');
  pushMarker('TEXI0001');
  pushInt32(options.formatId);
  pushInt32(options.flags ?? 0);
  pushInt32(options.textureWidth);
  pushInt32(options.textureHeight);
  pushInt32(options.imageWidth ?? options.textureWidth);
  pushInt32(options.imageHeight ?? options.textureHeight);
  pushInt32(0); // reserved

  const texbVersion = options.texbVersion ?? 'TEXB0003';
  const versionNum = Number.parseInt(texbVersion.slice(4), 10);
  pushMarker(texbVersion);
  pushInt32(1); // imageCount
  if (versionNum >= 3) {
    pushInt32(-1); // freeImageFormat
  }
  if (versionNum >= 4) {
    pushInt32(options.isVideoMp4Flag ? 1 : 0);
  }

  pushInt32(1); // mipCount
  pushInt32(options.mipWidth ?? options.textureWidth);
  pushInt32(options.mipHeight ?? options.textureHeight);
  if (versionNum >= 2) {
    pushInt32(options.isLz4 ? 1 : 0);
    pushInt32(options.decompressedSize ?? 0);
  }
  pushInt32(options.payload.length);
  chunks.push(Buffer.from(options.payload));

  return Buffer.concat(chunks);
}

describe('inspectTexHeader and decodeTexMip', () => {
  it('decodes raw RGBA8888, RG88, R8, DXT1/3/5 textures and LZ4-compressed payloads', () => {
    // 5x1 R8 mask compressed as 1 literal (0xFF) + 4-byte match repeat = 5 bytes of 0xFF.
    const lz4Payload = new Uint8Array([0x10, 0xff, 0x01, 0x00]);
    const lz4Tex = buildSyntheticTex({
      formatId: 9,
      textureWidth: 5,
      textureHeight: 1,
      texbVersion: 'TEXB0004',
      isLz4: true,
      decompressedSize: 5,
      payload: lz4Payload,
    });

    const lz4Header = inspectTexHeader(lz4Tex.subarray(0, TEX_HEADER_PEEK_BYTES), lz4Tex.length);
    expect(lz4Header.pixelFormat).toBe('r8');
    expect(lz4Header.isLz4).toBe(true);
    const decodedR8 = decodeTexMip(
      lz4Header,
      lz4Tex.subarray(lz4Header.dataOffset, lz4Header.dataOffset + lz4Header.byteLength),
    );
    expect(decodedR8).toEqual({
      kind: 'texture',
      pixelFormat: 'r8',
      width: 5,
      height: 1,
      bytes: new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff]),
    });

    // 4x4 DXT5 block (16 bytes) passed through directly for WebGL2 compressedTexImage2D.
    const dxt5Block = Buffer.alloc(16, 0xaa);
    const dxt5Tex = buildSyntheticTex({
      formatId: 4,
      textureWidth: 4,
      textureHeight: 4,
      payload: dxt5Block,
    });
    const dxt5Header = inspectTexHeader(dxt5Tex, dxt5Tex.length);
    const decodedDxt5 = decodeTexMip(
      dxt5Header,
      dxt5Tex.subarray(dxt5Header.dataOffset, dxt5Header.dataOffset + dxt5Header.byteLength),
    );
    expect(decodedDxt5).toEqual({
      kind: 'texture',
      pixelFormat: 'dxt5',
      width: 4,
      height: 4,
      bytes: dxt5Block,
    });

    // 2x1 RG88 flow map (4 bytes).
    const rgBytes = Buffer.from([10, 20, 30, 40]);
    const rgTex = buildSyntheticTex({
      formatId: 8,
      textureWidth: 2,
      textureHeight: 1,
      payload: rgBytes,
    });
    const rgHeader = inspectTexHeader(rgTex, rgTex.length);
    expect(
      decodeTexMip(rgHeader, rgTex.subarray(rgHeader.dataOffset, rgHeader.dataOffset + rgHeader.byteLength)),
    ).toEqual({
      kind: 'texture',
      pixelFormat: 'rg88',
      width: 2,
      height: 1,
      bytes: rgBytes,
    });
  });

  it('passes through embedded PNG/JPEG bytes and detects embedded MP4 from the header peek alone', () => {
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
    const pngTex = buildSyntheticTex({
      formatId: 0,
      textureWidth: 16,
      textureHeight: 16,
      payload: pngBytes,
    });
    const pngHeader = inspectTexHeader(pngTex, pngTex.length);
    expect(
      decodeTexMip(
        pngHeader,
        pngTex.subarray(pngHeader.dataOffset, pngHeader.dataOffset + pngHeader.byteLength),
      ),
    ).toEqual({
      kind: 'encoded-image',
      mime: 'image/png',
      bytes: pngBytes,
    });

    // Embedded MP4 detected purely from the first 256 bytes without buffering the full video.
    const fakeMp4 = new Uint8Array(1024);
    fakeMp4.set([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d], 0);
    const mp4Tex = buildSyntheticTex({
      formatId: 0,
      flags: TEX_FLAG_VIDEO_MP4,
      textureWidth: 1920,
      textureHeight: 1080,
      texbVersion: 'TEXB0004',
      isVideoMp4Flag: true,
      payload: fakeMp4,
    });

    const headerFromPeekOnly = inspectTexHeader(
      mp4Tex.subarray(0, TEX_HEADER_PEEK_BYTES),
      mp4Tex.length,
    );
    expect(headerFromPeekOnly.isVideoMp4).toBe(true);
    expect(headerFromPeekOnly.byteLength).toBe(1024);
    expect(headerFromPeekOnly.dataOffset + headerFromPeekOnly.byteLength).toBe(mp4Tex.length);
  });

  it('rejects unsupported formats, invalid headers, and truncated pixel payloads', () => {
    expect(() => inspectTexHeader(new Uint8Array(64), 64)).toThrow('Unsupported .tex header magic');

    const badFormat = buildSyntheticTex({
      formatId: 99,
      textureWidth: 4,
      textureHeight: 4,
      payload: new Uint8Array(64),
    });
    expect(() => inspectTexHeader(badFormat, badFormat.length)).toThrow(
      'Unsupported .tex pixel format ID: 99',
    );

    const truncatedRgba = buildSyntheticTex({
      formatId: 0,
      textureWidth: 4,
      textureHeight: 4,
      payload: new Uint8Array(10), // 4x4 RGBA requires 64 bytes
    });
    const header = inspectTexHeader(truncatedRgba, truncatedRgba.length);
    expect(() =>
      decodeTexMip(
        header,
        truncatedRgba.subarray(header.dataOffset, header.dataOffset + header.byteLength),
      ),
    ).toThrow('Truncated rgba8888 texture data');
  });
});
