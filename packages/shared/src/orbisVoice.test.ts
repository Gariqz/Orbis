import { describe, expect, it } from "vite-plus/test";

import {
  classifyOrbisFastIntent,
  decodeTurnAudioFrame,
  encodeTurnAudioFrame,
  float32ToPcm16,
  pcm16ToFloat32,
  splitSpeechClauses,
  stripOrbisWakeWord,
} from "./orbisVoice.ts";

describe("turn audio frame codec", () => {
  it("encodes and decodes big-endian uint32 turnId header with payload", () => {
    const payload = new Uint8Array([0x11, 0x22, 0x33, 0x44]);
    const frame = encodeTurnAudioFrame(0x01020304, payload);

    expect(Array.from(frame.slice(0, 4))).toEqual([0x01, 0x02, 0x03, 0x04]);
    const decoded = decodeTurnAudioFrame(frame);
    expect(decoded).not.toBeNull();
    expect(decoded?.turnId).toBe(0x01020304);
    expect(Array.from(decoded?.payload ?? [])).toEqual([0x11, 0x22, 0x33, 0x44]);
  });

  it("handles zero-length payload and high turnId values", () => {
    const frame = encodeTurnAudioFrame(42, new Uint8Array());
    const decoded = decodeTurnAudioFrame(frame);
    expect(decoded).toEqual({
      turnId: 42,
      payload: new Uint8Array(),
    });
  });

  it("returns null when frame is shorter than 4-byte header", () => {
    expect(decodeTurnAudioFrame(new Uint8Array())).toBeNull();
    expect(decodeTurnAudioFrame(new Uint8Array([1, 2, 3]))).toBeNull();
  });

  it("respects byteOffset on subarray frames", () => {
    const backing = new Uint8Array([0xff, 0x00, 0x00, 0x00, 0x07, 0xaa, 0xbb]);
    const slice = backing.subarray(1);
    const decoded = decodeTurnAudioFrame(slice);
    expect(decoded?.turnId).toBe(7);
    expect(Array.from(decoded?.payload ?? [])).toEqual([0xaa, 0xbb]);
  });
});

describe("splitSpeechClauses", () => {
  it("returns empty array for blank inputs", () => {
    expect(splitSpeechClauses("")).toEqual([]);
    expect(splitSpeechClauses("   \n\t  ")).toEqual([]);
  });

  it("splits on sentence boundaries and newlines without breaking decimals", () => {
    expect(
      splitSpeechClauses(
        "Total Rp 150.000 hari ini. Ada agenda baru! Mau lanjut?\nCek tagihan; selesai.",
      ),
    ).toEqual([
      "Total Rp 150.000 hari ini.",
      "Ada agenda baru!",
      "Mau lanjut?",
      "Cek tagihan;",
      "selesai.",
    ]);
  });

  it("splits overly long clauses on commas and word boundaries", () => {
    const longText =
      "Halo semuanya, hari ini kita perlu mengecek jadwal rapat mingguan, lalu meninjau ringkasan pengeluaran bulan ini dengan teliti";
    const clauses = splitSpeechClauses(longText, 48);
    expect(clauses.length).toBeGreaterThan(2);
    expect(clauses[0]).toBe("Halo semuanya,");
    for (const clause of clauses) {
      expect(clause.length).toBeLessThanOrEqual(48);
    }
  });

  it("splits unspaced overlong tokens cleanly", () => {
    const clauses = splitSpeechClauses("a".repeat(25), 10);
    expect(clauses).toEqual(["aaaaaaaaaa", "aaaaaaaaaa", "aaaaa"]);
  });
});

describe("stripOrbisWakeWord", () => {
  it("strips built-in Orbis wake words and greetings case-insensitively", () => {
    expect(stripOrbisWakeWord("Orbis, cek jadwal hari ini")).toEqual({
      matched: true,
      remainder: "cek jadwal hari ini",
    });
    expect(stripOrbisWakeWord("Hey Orbis! What is on my calendar?")).toEqual({
      matched: true,
      remainder: "What is on my calendar?",
    });
    expect(stripOrbisWakeWord("Hai, Orbis: catat kopi 25rb")).toEqual({
      matched: true,
      remainder: "catat kopi 25rb",
    });
    expect(stripOrbisWakeWord("Halo Orbis - rekap pengeluaran")).toEqual({
      matched: true,
      remainder: "rekap pengeluaran",
    });
    expect(stripOrbisWakeWord("OK Orbis")).toEqual({
      matched: true,
      remainder: "",
    });
    expect(stripOrbisWakeWord("oke orbis...")).toEqual({
      matched: true,
      remainder: "",
    });
  });

  it("supports custom wake word without matching partial word prefixes", () => {
    expect(stripOrbisWakeWord("Orbis Live, mulai sesi", "Orbis Live")).toEqual({
      matched: true,
      remainder: "mulai sesi",
    });
    expect(stripOrbisWakeWord("Order coffee now", "Or")).toEqual({
      matched: false,
      remainder: "Order coffee now",
    });
    expect(stripOrbisWakeWord("  regular chat text  ", "   ")).toEqual({
      matched: false,
      remainder: "regular chat text",
    });
  });
});

describe("classifyOrbisFastIntent", () => {
  it("detects voice stop phrases in English and Indonesian", () => {
    expect(classifyOrbisFastIntent("stop")).toEqual({ kind: "stop", arg: "stop" });
    expect(classifyOrbisFastIntent("Orbis berhenti!")).toEqual({
      kind: "stop",
      arg: "Orbis berhenti!",
    });
    expect(classifyOrbisFastIntent("batalkan")).toEqual({ kind: "stop", arg: "batalkan" });
  });

  it("routes calendar, predictions, recap, and capture intents in ID and EN", () => {
    expect(classifyOrbisFastIntent("Ada jadwal meeting jam 2?").kind).toBe("calendar");
    expect(classifyOrbisFastIntent("Show today's agenda on calendar").kind).toBe("calendar");

    expect(classifyOrbisFastIntent("Cek prediksi tagihan listrik").kind).toBe("predictions");
    expect(classifyOrbisFastIntent("Any new alerts or anomaly insights?").kind).toBe("predictions");

    expect(classifyOrbisFastIntent("Tolong rekap pengeluaran bulan ini").kind).toBe("life_recap");
    expect(classifyOrbisFastIntent("How much did I spend this week?").kind).toBe("life_recap");

    expect(classifyOrbisFastIntent("Catat beli kopi 25rb").kind).toBe("life_capture");
    expect(classifyOrbisFastIntent("Bought lunch for $12").kind).toBe("life_capture");
    expect(classifyOrbisFastIntent("Rp 75.000").kind).toBe("life_capture");
    expect(classifyOrbisFastIntent("Terima gaji 10jt").kind).toBe("life_capture");
  });

  it("routes daily_brief and recall intents before generic capture/recap", () => {
    expect(classifyOrbisFastIntent("brief pagi hari ini").kind).toBe("daily_brief");
    expect(classifyOrbisFastIntent("Give me the morning brief").kind).toBe("daily_brief");
    expect(classifyOrbisFastIntent("ringkasan hari ini dong").kind).toBe("daily_brief");
    expect(classifyOrbisFastIntent("daily brief").kind).toBe("daily_brief");
    expect(classifyOrbisFastIntent("mulai briefing").kind).toBe("daily_brief");

    expect(classifyOrbisFastIntent("ingat wifi kantor")).toEqual({
      kind: "recall",
      arg: "wifi kantor",
    });
    expect(classifyOrbisFastIntent("cari catatan server prod")).toEqual({
      kind: "recall",
      arg: "server prod",
    });
    expect(classifyOrbisFastIntent("recall docker compose port")).toEqual({
      kind: "recall",
      arg: "docker compose port",
    });
    expect(classifyOrbisFastIntent("remember when we deployed v2")).toEqual({
      kind: "recall",
      arg: "we deployed v2",
    });
    expect(classifyOrbisFastIntent("kapan terakhir bayar listrik")).toEqual({
      kind: "recall",
      arg: "bayar listrik",
    });
    // "ingatkan" is a reminder/life_capture cue, not recall.
    expect(classifyOrbisFastIntent("ingatkan besok jam 10 meeting").kind).toBe("calendar");
    expect(classifyOrbisFastIntent("ingatkan bayar tagihan").kind).toBe("predictions");
    expect(classifyOrbisFastIntent("ingatkan beli susu").kind).toBe("life_capture");
  });

  it("falls back to chat for general queries and empty text", () => {
    expect(classifyOrbisFastIntent("Jelaskan arsitektur WebSocket")).toEqual({
      kind: "chat",
      arg: "Jelaskan arsitektur WebSocket",
    });
    expect(classifyOrbisFastIntent("   ")).toEqual({
      kind: "chat",
      arg: "",
    });
  });
});

describe("PCM16 / Float32 conversion", () => {
  it("clamps Float32 samples and round-trips to little-endian PCM16", () => {
    const input = new Float32Array([-2.0, -1.0, -0.5, 0, 0.5, 1.0, 2.5]);
    const pcm16 = float32ToPcm16(input);
    expect(pcm16.byteLength).toBe(14);

    const view = new DataView(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength);
    expect(view.getInt16(0, true)).toBe(-32768);
    expect(view.getInt16(2, true)).toBe(-32768);
    expect(view.getInt16(6, true)).toBe(0);
    expect(view.getInt16(10, true)).toBe(32767);
    expect(view.getInt16(12, true)).toBe(32767);

    const roundTrip = pcm16ToFloat32(pcm16);
    expect(roundTrip.length).toBe(7);
    expect(roundTrip[0]).toBeCloseTo(-1, 4);
    expect(roundTrip[2]).toBeCloseTo(-0.5, 3);
    expect(roundTrip[3]).toBe(0);
    expect(roundTrip[4]).toBeCloseTo(0.5, 3);
    expect(roundTrip[5]).toBeCloseTo(1, 4);
  });

  it("truncates odd trailing byte gracefully in pcm16ToFloat32", () => {
    const bytes = new Uint8Array([0x00, 0x00, 0xff, 0x7f, 0xaa]);
    const floats = pcm16ToFloat32(bytes);
    expect(floats.length).toBe(2);
    expect(floats[0]).toBe(0);
    expect(floats[1]).toBeCloseTo(1, 4);

    expect(pcm16ToFloat32(new Uint8Array([0xaa])).length).toBe(0);
  });
});
