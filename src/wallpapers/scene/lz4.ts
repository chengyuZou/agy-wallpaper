// Hard upper bound for a single decompressed texture or entry (256 MiB) to guard against corrupted headers.
export const MAX_LZ4_DECOMPRESSED_BYTES = 256 * 1024 * 1024;

const MIN_MATCH_LENGTH = 4;

// Decompresses a single raw LZ4 block into a pre-allocated buffer of expectedSize bytes.
// Callers must pass the uncompressed size recorded by the surrounding container (e.g. TEXB header).
export function decompressLz4Block(
  compressedBytes: Uint8Array,
  expectedSize: number,
): Uint8Array {
  if (
    !Number.isInteger(expectedSize) ||
    expectedSize < 0 ||
    expectedSize > MAX_LZ4_DECOMPRESSED_BYTES
  ) {
    throw new Error(`Invalid LZ4 expected size: ${expectedSize}`);
  }

  if (expectedSize === 0) {
    return new Uint8Array(0);
  }

  const output = new Uint8Array(expectedSize);
  let inputOffset = 0;
  let outputOffset = 0;

  while (inputOffset < compressedBytes.length) {
    const token = compressedBytes[inputOffset++]!;

    let literalLength = token >>> 4;
    if (literalLength === 15) {
      let extraByte: number;
      do {
        if (inputOffset >= compressedBytes.length) {
          throw new Error('Truncated LZ4 literal length.');
        }
        extraByte = compressedBytes[inputOffset++]!;
        literalLength += extraByte;
      } while (extraByte === 255);
    }

    if (
      inputOffset + literalLength > compressedBytes.length ||
      outputOffset + literalLength > expectedSize
    ) {
      throw new Error('LZ4 literal run exceeds input or output bounds.');
    }

    output.set(compressedBytes.subarray(inputOffset, inputOffset + literalLength), outputOffset);
    inputOffset += literalLength;
    outputOffset += literalLength;

    // The final sequence in an LZ4 block ends right after literals with no match offset.
    if (inputOffset >= compressedBytes.length) {
      break;
    }

    if (inputOffset + 2 > compressedBytes.length) {
      throw new Error('Truncated LZ4 match distance.');
    }
    const matchDistance =
      compressedBytes[inputOffset]! | (compressedBytes[inputOffset + 1]! << 8);
    inputOffset += 2;

    if (matchDistance === 0 || matchDistance > outputOffset) {
      throw new Error(`Invalid LZ4 match distance: ${matchDistance}`);
    }

    let matchLength = token & 0x0f;
    if (matchLength === 15) {
      let extraByte: number;
      do {
        if (inputOffset >= compressedBytes.length) {
          throw new Error('Truncated LZ4 match length.');
        }
        extraByte = compressedBytes[inputOffset++]!;
        matchLength += extraByte;
      } while (extraByte === 255);
    }
    matchLength += MIN_MATCH_LENGTH;

    if (outputOffset + matchLength > expectedSize) {
      throw new Error('LZ4 match run exceeds output bounds.');
    }

    if (matchDistance === 1) {
      // Single-byte repeat (solid pixels/masks) maps directly to memset via TypedArray.fill.
      output.fill(output[outputOffset - 1]!, outputOffset, outputOffset + matchLength);
      outputOffset += matchLength;
    } else if (matchDistance >= matchLength) {
      // Non-overlapping back-reference copies in a single memmove via copyWithin.
      const sourceStart = outputOffset - matchDistance;
      output.copyWithin(outputOffset, sourceStart, sourceStart + matchLength);
      outputOffset += matchLength;
    } else {
      // Overlapping repeat (e.g. 4-byte RGBA pattern): copy the non-overlapping seed first,
      // then double the already-written prefix until matchLength bytes are filled.
      output.copyWithin(outputOffset, outputOffset - matchDistance, outputOffset);
      let copied = matchDistance;
      while (copied < matchLength) {
        const chunk = Math.min(copied, matchLength - copied);
        output.copyWithin(outputOffset + copied, outputOffset, outputOffset + chunk);
        copied += chunk;
      }
      outputOffset += matchLength;
    }
  }

  if (outputOffset !== expectedSize) {
    throw new Error(`LZ4 decoded ${outputOffset} bytes, expected ${expectedSize}.`);
  }

  return output;
}
