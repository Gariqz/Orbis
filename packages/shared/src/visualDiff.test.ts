import * as NodeZlib from "node:zlib";
import { describe, expect, it } from "vite-plus/test";

import {
  buildVisualDiffOverlayPng,
  comparePngBuffers,
  decodePngRgba,
  encodeRgbaPng,
} from "./visualDiff.ts";

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function crc32(typeBytes: Uint8Array, data: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of typeBytes) {
    c ^= byte;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  for (const byte of data) {
    c ^= byte;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new Uint8Array([
    type.charCodeAt(0),
    type.charCodeAt(1),
    type.charCodeAt(2),
    type.charCodeAt(3),
  ]);
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  out.set(typeBytes, 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(typeBytes, data), false);
  return out;
}

function buildCustomPng(input: {
  readonly width: number;
  readonly height: number;
  readonly colorType: 0 | 2 | 6;
  readonly rawScanlines: Uint8Array;
}): Uint8Array {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, input.width, false);
  view.setUint32(4, input.height, false);
  ihdr[8] = 8;
  ihdr[9] = input.colorType;

  const chunks = [
    PNG_SIGNATURE,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", NodeZlib.deflateSync(input.rawScanlines)),
    makeChunk("IEND", new Uint8Array(0)),
  ];
  const total = chunks.reduce((acc, chunk) => acc + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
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

describe("visualDiff", () => {
  it("encodes and decodes RGBA PNGs cleanly", () => {
    const rgba = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 10, 20, 30, 128]);
    const png = encodeRgbaPng(2, 2, rgba);
    const decoded = decodePngRgba(png);

    expect(decoded.width).toBe(2);
    expect(decoded.height).toBe(2);
    expect(Array.from(decoded.rgba)).toEqual(Array.from(rgba));
  });

  it("unfilters all 5 PNG scanline filter types (None, Sub, Up, Average, Paeth) and normalizes RGB/Grayscale", () => {
    // 3x5 RGB image exercising filters 0, 1, 2, 3, 4 across rows.
    const width = 3;
    const height = 5;
    const bpp = 3;
    const stride = width * bpp;
    const pixels = new Uint8Array([
      10, 20, 30, 40, 50, 60, 70, 80, 90, 15, 25, 35, 100, 110, 120, 200, 210, 220, 5, 15, 25, 90,
      95, 100, 180, 190, 200, 250, 10, 20, 30, 40, 50, 60, 70, 80, 12, 34, 56, 78, 90, 123, 234, 45,
      67,
    ]);

    const raw = new Uint8Array(height * (1 + stride));
    for (let y = 0; y < height; y += 1) {
      const filterType = y; // 0, 1, 2, 3, 4
      const rowStart = y * (1 + stride);
      raw[rowStart] = filterType;
      for (let x = 0; x < stride; x += 1) {
        const cur = pixels[y * stride + x]!;
        const a = x >= bpp ? pixels[y * stride + x - bpp]! : 0;
        const b = y > 0 ? pixels[(y - 1) * stride + x]! : 0;
        const c = y > 0 && x >= bpp ? pixels[(y - 1) * stride + x - bpp]! : 0;
        let encoded = cur;
        if (filterType === 1) encoded = (cur - a) & 0xff;
        if (filterType === 2) encoded = (cur - b) & 0xff;
        if (filterType === 3) encoded = (cur - ((a + b) >> 1)) & 0xff;
        if (filterType === 4) encoded = (cur - paethPredictor(a, b, c)) & 0xff;
        raw[rowStart + 1 + x] = encoded;
      }
    }

    const rgbPng = buildCustomPng({ width, height, colorType: 2, rawScanlines: raw });
    const decodedRgb = decodePngRgba(rgbPng);
    expect(decodedRgb.width).toBe(3);
    expect(decodedRgb.height).toBe(5);
    for (let i = 0; i < width * height; i += 1) {
      expect(decodedRgb.rgba[i * 4]).toBe(pixels[i * 3]);
      expect(decodedRgb.rgba[i * 4 + 1]).toBe(pixels[i * 3 + 1]);
      expect(decodedRgb.rgba[i * 4 + 2]).toBe(pixels[i * 3 + 2]);
      expect(decodedRgb.rgba[i * 4 + 3]).toBe(255);
    }

    // Also test Grayscale (colorType 0)
    const grayRaw = new Uint8Array([0, 42, 128]);
    const grayPng = buildCustomPng({ width: 2, height: 1, colorType: 0, rawScanlines: grayRaw });
    const decodedGray = decodePngRgba(grayPng);
    expect(Array.from(decodedGray.rgba)).toEqual([42, 42, 42, 255, 128, 128, 128, 255]);
  });

  it("rejects invalid signatures, oversized buffers, out-of-range dimensions, and zip bombs", () => {
    expect(() => decodePngRgba(new Uint8Array([1, 2, 3]))).toThrow(/signature/i);

    const oversized = new Uint8Array(16 * 1024 * 1024 + 1);
    expect(() => decodePngRgba(oversized)).toThrow(/maximum allowed size/i);

    // Dimension > 8192 in IHDR
    const badDimIhdr = new Uint8Array(13);
    const badDimView = new DataView(badDimIhdr.buffer);
    badDimView.setUint32(0, 8193, false);
    badDimView.setUint32(4, 1, false);
    badDimIhdr[8] = 8;
    badDimIhdr[9] = 6;
    const badDimPng = new Uint8Array([
      ...PNG_SIGNATURE,
      ...makeChunk("IHDR", badDimIhdr),
      ...makeChunk("IDAT", NodeZlib.deflateSync(new Uint8Array([0, 0, 0, 0, 0]))),
      ...makeChunk("IEND", new Uint8Array(0)),
    ]);
    expect(() => decodePngRgba(badDimPng)).toThrow(/dimensions/i);

    // Zip bomb: IHDR claims 1x1 (maxOutputLength = 1*1*4 + 1 + 1024 = 1029), but IDAT inflates to 4096 bytes.
    const bombIhdr = new Uint8Array(13);
    const bombView = new DataView(bombIhdr.buffer);
    bombView.setUint32(0, 1, false);
    bombView.setUint32(4, 1, false);
    bombIhdr[8] = 8;
    bombIhdr[9] = 6;
    const bombPayload = NodeZlib.deflateSync(new Uint8Array(4096));
    const bombPng = new Uint8Array([
      ...PNG_SIGNATURE,
      ...makeChunk("IHDR", bombIhdr),
      ...makeChunk("IDAT", bombPayload),
      ...makeChunk("IEND", new Uint8Array(0)),
    ]);
    expect(() => decodePngRgba(bombPng)).toThrow();
  });

  it("compares identical, within-tolerance, differing, and mismatched-dimension PNGs", () => {
    const baselineRgba = new Uint8Array(4 * 4 * 4);
    for (let i = 0; i < baselineRgba.length; i += 4) {
      baselineRgba[i] = 100;
      baselineRgba[i + 1] = 150;
      baselineRgba[i + 2] = 200;
      baselineRgba[i + 3] = 255;
    }
    const baseline = encodeRgbaPng(4, 4, baselineRgba);

    // Identical
    expect(comparePngBuffers({ baseline, actual: baseline })).toEqual({
      passed: true,
      width: 4,
      height: 4,
      baselineWidth: 4,
      baselineHeight: 4,
      dimensionMismatch: false,
      totalPixels: 16,
      diffPixels: 0,
      diffPercent: 0,
      maxDiffPercent: 0,
    });

    // Small channel jitter within default tolerance (2)
    const jitteredRgba = baselineRgba.slice();
    jitteredRgba[0] = 102;
    const jittered = encodeRgbaPng(4, 4, jitteredRgba);
    expect(comparePngBuffers({ baseline, actual: jittered }).diffPixels).toBe(0);
    expect(comparePngBuffers({ baseline, actual: jittered, channelTolerance: 0 }).diffPixels).toBe(
      1,
    );

    // 2 of 16 pixels changed = 12.5%
    const changedRgba = baselineRgba.slice();
    changedRgba[0] = 200;
    changedRgba[4] = 200;
    const changed = encodeRgbaPng(4, 4, changedRgba);
    const failedDiff = comparePngBuffers({ baseline, actual: changed, maxDiffPercent: 10 });
    expect(failedDiff).toEqual({
      passed: false,
      width: 4,
      height: 4,
      baselineWidth: 4,
      baselineHeight: 4,
      dimensionMismatch: false,
      totalPixels: 16,
      diffPixels: 2,
      diffPercent: 12.5,
      maxDiffPercent: 10,
    });

    const passedDiff = comparePngBuffers({ baseline, actual: changed, maxDiffPercent: 15 });
    expect(passedDiff.passed).toBe(true);
    expect(passedDiff.diffPercent).toBe(12.5);

    // Dimension mismatch
    const otherSize = encodeRgbaPng(2, 2, new Uint8Array(2 * 2 * 4));
    expect(comparePngBuffers({ baseline, actual: otherSize, maxDiffPercent: 100 })).toEqual({
      passed: false,
      width: 2,
      height: 2,
      baselineWidth: 4,
      baselineHeight: 4,
      dimensionMismatch: true,
      totalPixels: 16,
      diffPixels: 16,
      diffPercent: 100,
      maxDiffPercent: 100,
    });
  });

  it("builds diff overlay PNG with dimmed unchanged pixels, highlighted diff pixels, and null on dimension mismatch", () => {
    const baselineRgba = new Uint8Array([100, 150, 200, 255, 200, 100, 50, 255]);
    const baseline = encodeRgbaPng(2, 1, baselineRgba);

    // Identical PNGs -> both pixels dimmed grayscale
    const identicalOverlay = buildVisualDiffOverlayPng({ baseline, actual: baseline });
    expect(identicalOverlay).not.toBeNull();
    const decodedIdentical = decodePngRgba(identicalOverlay!);
    const expectedLum0 = Math.round((0.299 * 100 + 0.587 * 150 + 0.114 * 200) * 0.35);
    const expectedLum1 = Math.round((0.299 * 200 + 0.587 * 100 + 0.114 * 50) * 0.35);
    expect(Array.from(decodedIdentical.rgba)).toEqual([
      expectedLum0,
      expectedLum0,
      expectedLum0,
      255,
      expectedLum1,
      expectedLum1,
      expectedLum1,
      255,
    ]);

    // First pixel differs (> channelTolerance), second pixel stays within default tolerance
    const actualRgba = new Uint8Array([250, 150, 200, 255, 201, 100, 50, 255]);
    const actual = encodeRgbaPng(2, 1, actualRgba);
    const diffOverlay = buildVisualDiffOverlayPng({ baseline, actual });
    expect(diffOverlay).not.toBeNull();
    const decodedDiff = decodePngRgba(diffOverlay!);
    const expectedUnchangedLum = Math.round((0.299 * 201 + 0.587 * 100 + 0.114 * 50) * 0.35);
    expect(Array.from(decodedDiff.rgba)).toEqual([
      255,
      45,
      115,
      255,
      expectedUnchangedLum,
      expectedUnchangedLum,
      expectedUnchangedLum,
      255,
    ]);

    // Mismatched dimensions -> null
    const mismatched = encodeRgbaPng(1, 2, new Uint8Array(1 * 2 * 4));
    expect(buildVisualDiffOverlayPng({ baseline, actual: mismatched })).toBeNull();
  });
});
