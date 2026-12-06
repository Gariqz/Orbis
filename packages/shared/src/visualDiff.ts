import * as NodeZlib from "node:zlib";

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_PNG_BYTES = 16 * 1024 * 1024;
const MAX_PNG_DIMENSION = 8192;
const DEFAULT_CHANNEL_TOLERANCE = 2;
const DEFAULT_MAX_DIFF_PERCENT = 0;

export interface DecodedPngImage {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

export interface VisualDiffResult {
  readonly passed: boolean;
  readonly width: number;
  readonly height: number;
  readonly baselineWidth: number;
  readonly baselineHeight: number;
  readonly dimensionMismatch: boolean;
  readonly totalPixels: number;
  readonly diffPixels: number;
  readonly diffPercent: number;
  readonly maxDiffPercent: number;
}

interface PngHeader {
  readonly width: number;
  readonly height: number;
  readonly colorType: 0 | 2 | 6;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(typeBytes: Uint8Array, data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < typeBytes.length; i += 1) {
    c = CRC32_TABLE[(c ^ typeBytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  for (let i = 0; i < data.length; i += 1) {
    c = CRC32_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new Uint8Array([
    type.charCodeAt(0),
    type.charCodeAt(1),
    type.charCodeAt(2),
    type.charCodeAt(3),
  ]);
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  chunk.set(typeBytes, 4);
  chunk.set(data, 8);
  view.setUint32(8 + data.length, crc32(typeBytes, data), false);
  return chunk;
}

function concatBytes(parts: ReadonlyArray<Uint8Array>, totalLength: number): Uint8Array {
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function channelsForColorType(colorType: 0 | 2 | 6): 1 | 3 | 4 {
  if (colorType === 0) return 1;
  if (colorType === 2) return 3;
  return 4;
}

function parseIhdr(bytes: Uint8Array, view: DataView, dataStart: number): PngHeader {
  const width = view.getUint32(dataStart, false);
  const height = view.getUint32(dataStart + 4, false);
  if (width <= 0 || height <= 0 || width > MAX_PNG_DIMENSION || height > MAX_PNG_DIMENSION) {
    throw new Error(
      `Unsupported PNG dimensions ${width}x${height}; expected 1..${MAX_PNG_DIMENSION}.`,
    );
  }

  const bitDepth = bytes[dataStart + 8]!;
  if (bitDepth !== 8) {
    throw new Error(`Unsupported PNG bit depth ${bitDepth}; expected 8.`);
  }

  const colorType = bytes[dataStart + 9]!;
  if (colorType !== 0 && colorType !== 2 && colorType !== 6) {
    throw new Error(`Unsupported PNG color type ${colorType}; expected 0, 2, or 6.`);
  }

  const compression = bytes[dataStart + 10]!;
  if (compression !== 0) {
    throw new Error(`Unsupported PNG compression method ${compression}; expected 0.`);
  }

  const filterMethod = bytes[dataStart + 11]!;
  if (filterMethod !== 0) {
    throw new Error(`Unsupported PNG filter method ${filterMethod}; expected 0.`);
  }

  const interlace = bytes[dataStart + 12]!;
  if (interlace !== 0) {
    throw new Error(`Unsupported PNG interlace method ${interlace}; expected 0.`);
  }

  return { width, height, colorType };
}

function unfilterAndNormalizeRgba(inflated: Uint8Array, header: PngHeader): Uint8Array {
  const { width, height, colorType } = header;
  const bpp = channelsForColorType(colorType);
  const stride = width * bpp;
  const expectedLength = height * (1 + stride);
  if (inflated.length !== expectedLength) {
    throw new Error(
      `Invalid PNG scanline length: expected ${expectedLength} bytes, got ${inflated.length}.`,
    );
  }

  const rgba = new Uint8Array(width * height * 4);
  let prev = new Uint8Array(stride);
  let curr = new Uint8Array(stride);

  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + stride);
    const filterType = inflated[rowStart]!;
    const dataStart = rowStart + 1;

    switch (filterType) {
      case 0:
        curr.set(inflated.subarray(dataStart, dataStart + stride));
        break;
      case 1:
        for (let x = 0; x < stride; x += 1) {
          const a = x >= bpp ? curr[x - bpp]! : 0;
          curr[x] = (inflated[dataStart + x]! + a) & 0xff;
        }
        break;
      case 2:
        for (let x = 0; x < stride; x += 1) {
          curr[x] = (inflated[dataStart + x]! + prev[x]!) & 0xff;
        }
        break;
      case 3:
        for (let x = 0; x < stride; x += 1) {
          const a = x >= bpp ? curr[x - bpp]! : 0;
          const b = prev[x]!;
          curr[x] = (inflated[dataStart + x]! + ((a + b) >> 1)) & 0xff;
        }
        break;
      case 4:
        for (let x = 0; x < stride; x += 1) {
          const a = x >= bpp ? curr[x - bpp]! : 0;
          const b = prev[x]!;
          const c = x >= bpp ? prev[x - bpp]! : 0;
          curr[x] = (inflated[dataStart + x]! + paethPredictor(a, b, c)) & 0xff;
        }
        break;
      default:
        throw new Error(`Unsupported PNG scanline filter type ${filterType}.`);
    }

    const dstRowOffset = y * width * 4;
    if (bpp === 4) {
      rgba.set(curr, dstRowOffset);
    } else if (bpp === 3) {
      for (let px = 0; px < width; px += 1) {
        const src = px * 3;
        const dst = dstRowOffset + px * 4;
        rgba[dst] = curr[src]!;
        rgba[dst + 1] = curr[src + 1]!;
        rgba[dst + 2] = curr[src + 2]!;
        rgba[dst + 3] = 255;
      }
    } else {
      for (let px = 0; px < width; px += 1) {
        const g = curr[px]!;
        const dst = dstRowOffset + px * 4;
        rgba[dst] = g;
        rgba[dst + 1] = g;
        rgba[dst + 2] = g;
        rgba[dst + 3] = 255;
      }
    }

    const nextPrev = curr;
    curr = prev;
    prev = nextPrev;
  }

  return rgba;
}

export function decodePngRgba(bytes: Uint8Array): DecodedPngImage {
  if (bytes.byteLength > MAX_PNG_BYTES) {
    throw new Error(
      `PNG exceeds maximum allowed size (${bytes.byteLength} > ${MAX_PNG_BYTES} bytes).`,
    );
  }
  if (bytes.byteLength < PNG_SIGNATURE.length) {
    throw new Error("Invalid PNG: buffer is shorter than PNG signature.");
  }
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      throw new Error("Invalid PNG signature.");
    }
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = PNG_SIGNATURE.length;
  let header: PngHeader | null = null;
  let sawIend = false;
  const idatChunks: Array<Uint8Array> = [];
  let idatTotalLength = 0;

  while (offset < bytes.length) {
    if (offset + 12 > bytes.length) {
      throw new Error("Truncated PNG chunk header.");
    }
    const length = view.getUint32(offset, false);
    const type = String.fromCharCode(
      bytes[offset + 4]!,
      bytes[offset + 5]!,
      bytes[offset + 6]!,
      bytes[offset + 7]!,
    );
    const dataStart = offset + 8;
    if (length > bytes.length - offset - 12) {
      throw new Error(`Truncated PNG chunk "${type}".`);
    }
    const dataEnd = dataStart + length;

    if (header === null) {
      if (type !== "IHDR" || length !== 13) {
        throw new Error(`Invalid PNG: expected 13-byte IHDR chunk first, found "${type}".`);
      }
      header = parseIhdr(bytes, view, dataStart);
    } else if (type === "IHDR") {
      throw new Error("Invalid PNG: duplicate IHDR chunk.");
    } else if (type === "IDAT") {
      idatTotalLength += length;
      if (idatTotalLength > MAX_PNG_BYTES) {
        throw new Error(`PNG IDAT payload exceeds maximum size (${MAX_PNG_BYTES} bytes).`);
      }
      idatChunks.push(bytes.subarray(dataStart, dataEnd));
    } else if (type === "IEND") {
      sawIend = true;
      break;
    }

    offset = dataEnd + 4;
  }

  if (header === null) {
    throw new Error("Invalid PNG: missing IHDR chunk.");
  }
  if (!sawIend) {
    throw new Error("Invalid PNG: missing IEND chunk.");
  }
  if (idatChunks.length === 0) {
    throw new Error("Invalid PNG: missing IDAT image data.");
  }

  const compressed = concatBytes(idatChunks, idatTotalLength);
  const maxOutputLength = header.width * header.height * 4 + header.height + 1024;
  const inflated = NodeZlib.inflateSync(compressed, { maxOutputLength });
  const rgba = unfilterAndNormalizeRgba(inflated, header);

  return {
    width: header.width,
    height: header.height,
    rgba,
  };
}

export function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width > MAX_PNG_DIMENSION ||
    height > MAX_PNG_DIMENSION
  ) {
    throw new Error(
      `Invalid PNG dimensions ${width}x${height}; expected integers in 1..${MAX_PNG_DIMENSION}.`,
    );
  }
  const expectedRgbaLength = width * height * 4;
  if (rgba.byteLength !== expectedRgbaLength) {
    throw new Error(
      `Invalid RGBA buffer length ${rgba.byteLength}; expected ${expectedRgbaLength}.`,
    );
  }

  const rowStride = width * 4;
  const raw = new Uint8Array(height * (1 + rowStride));
  for (let y = 0; y < height; y += 1) {
    const srcOffset = y * rowStride;
    const dstOffset = y * (1 + rowStride);
    raw[dstOffset] = 0;
    raw.set(rgba.subarray(srcOffset, srcOffset + rowStride), dstOffset + 1);
  }

  const ihdrData = new Uint8Array(13);
  const ihdrView = new DataView(ihdrData.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdrData[8] = 8;
  ihdrData[9] = 6;
  ihdrData[10] = 0;
  ihdrData[11] = 0;
  ihdrData[12] = 0;

  const compressed = NodeZlib.deflateSync(raw);
  const ihdrChunk = makePngChunk("IHDR", ihdrData);
  const idatChunk = makePngChunk("IDAT", compressed);
  const iendChunk = makePngChunk("IEND", new Uint8Array(0));
  const totalLength = PNG_SIGNATURE.length + ihdrChunk.length + idatChunk.length + iendChunk.length;
  if (totalLength > MAX_PNG_BYTES) {
    throw new Error(`Encoded PNG exceeds maximum allowed size (${MAX_PNG_BYTES} bytes).`);
  }

  return concatBytes([PNG_SIGNATURE, ihdrChunk, idatChunk, iendChunk], totalLength);
}

function normalizeMaxDiffPercent(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return DEFAULT_MAX_DIFF_PERCENT;
  }
  return Math.max(0, Math.min(100, value));
}

function normalizeChannelTolerance(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return DEFAULT_CHANNEL_TOLERANCE;
  }
  return Math.max(0, Math.min(255, Math.floor(value)));
}

function isPixelDiff(
  baseline: Uint8Array,
  actual: Uint8Array,
  offset: number,
  channelTolerance: number,
): boolean {
  return (
    Math.abs(baseline[offset]! - actual[offset]!) > channelTolerance ||
    Math.abs(baseline[offset + 1]! - actual[offset + 1]!) > channelTolerance ||
    Math.abs(baseline[offset + 2]! - actual[offset + 2]!) > channelTolerance ||
    Math.abs(baseline[offset + 3]! - actual[offset + 3]!) > channelTolerance
  );
}

export function comparePngBuffers(input: {
  readonly baseline: Uint8Array;
  readonly actual: Uint8Array;
  readonly maxDiffPercent?: number | undefined;
  readonly channelTolerance?: number | undefined;
}): VisualDiffResult {
  const maxDiffPercent = normalizeMaxDiffPercent(input.maxDiffPercent);
  const channelTolerance = normalizeChannelTolerance(input.channelTolerance);
  const baseline = decodePngRgba(input.baseline);
  const actual = decodePngRgba(input.actual);

  if (baseline.width !== actual.width || baseline.height !== actual.height) {
    const totalPixels = Math.max(baseline.width * baseline.height, actual.width * actual.height);
    return {
      passed: false,
      width: actual.width,
      height: actual.height,
      baselineWidth: baseline.width,
      baselineHeight: baseline.height,
      dimensionMismatch: true,
      totalPixels,
      diffPixels: totalPixels,
      diffPercent: 100,
      maxDiffPercent,
    };
  }

  const totalPixels = actual.width * actual.height;
  let diffPixels = 0;
  for (let i = 0; i < totalPixels; i += 1) {
    if (isPixelDiff(baseline.rgba, actual.rgba, i * 4, channelTolerance)) {
      diffPixels += 1;
    }
  }

  const diffPercent = totalPixels === 0 ? 0 : (diffPixels / totalPixels) * 100;
  return {
    passed: diffPercent <= maxDiffPercent,
    width: actual.width,
    height: actual.height,
    baselineWidth: baseline.width,
    baselineHeight: baseline.height,
    dimensionMismatch: false,
    totalPixels,
    diffPixels,
    diffPercent,
    maxDiffPercent,
  };
}

export function buildVisualDiffOverlayPng(input: {
  readonly baseline: Uint8Array;
  readonly actual: Uint8Array;
  readonly channelTolerance?: number | undefined;
}): Uint8Array | null {
  const channelTolerance = normalizeChannelTolerance(input.channelTolerance);
  const baseline = decodePngRgba(input.baseline);
  const actual = decodePngRgba(input.actual);

  if (baseline.width !== actual.width || baseline.height !== actual.height) {
    return null;
  }

  const totalPixels = actual.width * actual.height;
  const overlayRgba = new Uint8Array(totalPixels * 4);
  for (let i = 0; i < totalPixels; i += 1) {
    const offset = i * 4;
    if (isPixelDiff(baseline.rgba, actual.rgba, offset, channelTolerance)) {
      overlayRgba[offset] = 255;
      overlayRgba[offset + 1] = 45;
      overlayRgba[offset + 2] = 115;
      overlayRgba[offset + 3] = 255;
    } else {
      const r = actual.rgba[offset]!;
      const g = actual.rgba[offset + 1]!;
      const b = actual.rgba[offset + 2]!;
      const dimmed = Math.round((0.299 * r + 0.587 * g + 0.114 * b) * 0.35);
      overlayRgba[offset] = dimmed;
      overlayRgba[offset + 1] = dimmed;
      overlayRgba[offset + 2] = dimmed;
      overlayRgba[offset + 3] = 255;
    }
  }

  return encodeRgbaPng(actual.width, actual.height, overlayRgba);
}
