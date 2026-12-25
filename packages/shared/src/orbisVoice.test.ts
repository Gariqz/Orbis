import { describe, expect, it } from "vite-plus/test";

import {
  buildOrbisConversationPrompt,
  classifyOrbisFastIntent,
  classifyVoiceIntentTier,
  decodeTurnAudioFrame,
  detectMixedOrIndonesianLanguage,
  encodeTurnAudioFrame,
  float32ToPcm16,
  isHallucinatedTranscript,
  matchOrbisWakeWord,
  ORBIS_VOICE_MAX_HISTORY_TURNS,
  parseOrbisVoiceWorkflowIntent,
  parseVoiceApprovalDecision,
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

describe("matchOrbisWakeWord", () => {
  it("matches one-shot ID/EN commands and strips leading filler", () => {
    expect(matchOrbisWakeWord("Orbis, catat beli kopi 35rb")).toEqual({
      matched: true,
      matchedPhrase: "Orbis",
      remainder: "catat beli kopi 35rb",
      isStandaloneWake: false,
    });
    expect(matchOrbisWakeWord("Hey Orbis what's my schedule")).toEqual({
      matched: true,
      matchedPhrase: "Hey Orbis",
      remainder: "what's my schedule",
      isStandaloneWake: false,
    });
    expect(matchOrbisWakeWord("um, hai orbis: cek jadwal")).toEqual({
      matched: true,
      matchedPhrase: "hai orbis",
      remainder: "cek jadwal",
      isStandaloneWake: false,
    });
  });

  it("identifies standalone wake phrases", () => {
    expect(matchOrbisWakeWord("Orbis")).toEqual({
      matched: true,
      matchedPhrase: "Orbis",
      remainder: "",
      isStandaloneWake: true,
    });
    expect(matchOrbisWakeWord("Hai Orbis!")).toEqual({
      matched: true,
      matchedPhrase: "Hai Orbis",
      remainder: "",
      isStandaloneWake: true,
    });
    expect(matchOrbisWakeWord("eh orbis")).toEqual({
      matched: true,
      matchedPhrase: "orbis",
      remainder: "",
      isStandaloneWake: true,
    });
  });

  it("supports phonetic STT variants and custom wake word", () => {
    expect(matchOrbisWakeWord("orvis catat kopi 35rb")).toEqual({
      matched: true,
      matchedPhrase: "orvis",
      remainder: "catat kopi 35rb",
      isStandaloneWake: false,
    });
    expect(matchOrbisWakeWord("hai orbi jadwal hari ini")).toEqual({
      matched: true,
      matchedPhrase: "hai orbi",
      remainder: "jadwal hari ini",
      isStandaloneWake: false,
    });
    expect(matchOrbisWakeWord("oke or bis rekap")).toEqual({
      matched: true,
      matchedPhrase: "oke or bis",
      remainder: "rekap",
      isStandaloneWake: false,
    });
    expect(matchOrbisWakeWord("orbes, brief pagi")).toEqual({
      matched: true,
      matchedPhrase: "orbes",
      remainder: "brief pagi",
      isStandaloneWake: false,
    });
    expect(matchOrbisWakeWord("orbisnya?")).toEqual({
      matched: false,
      matchedPhrase: "",
      remainder: "",
      isStandaloneWake: false,
    });
    expect(matchOrbisWakeWord("Hey Jarvis, open calendar", "Hey Jarvis")).toEqual({
      matched: true,
      matchedPhrase: "Hey Jarvis",
      remainder: "open calendar",
      isStandaloneWake: false,
    });
  });

  it("rejects negative false-positive words and empty inputs", () => {
    for (const input of [
      "",
      "   ",
      "orbit satelit bumi",
      "orbiting mars",
      "pergi ke office sekarang",
      "order makanan online",
      "orbisnya bagus",
      "um, uh, orbis",
    ]) {
      expect(matchOrbisWakeWord(input)).toEqual({
        matched: false,
        matchedPhrase: "",
        remainder: "",
        isStandaloneWake: false,
      });
    }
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

describe("classifyVoiceIntentTier", () => {
  it("routes fast intents and clipboard commands to fast_tier1", () => {
    expect(classifyVoiceIntentTier("stop")).toBe("fast_tier1");
    expect(classifyVoiceIntentTier("brief pagi")).toBe("fast_tier1");
    expect(classifyVoiceIntentTier("Ada jadwal meeting jam 2?")).toBe("fast_tier1");
    expect(classifyVoiceIntentTier("Catat kopi 25rb")).toBe("fast_tier1");
    expect(classifyVoiceIntentTier("Cek prediksi tagihan")).toBe("fast_tier1");
    expect(classifyVoiceIntentTier("rekap pengeluaran minggu ini")).toBe("fast_tier1");
    expect(classifyVoiceIntentTier("ingat wifi kantor")).toBe("fast_tier1");

    expect(classifyVoiceIntentTier("salin ke clipboard")).toBe("fast_tier1");
    expect(classifyVoiceIntentTier("kirim ke clipboard sekarang")).toBe("fast_tier1");
    expect(classifyVoiceIntentTier("copy to clipboard")).toBe("fast_tier1");
    expect(classifyVoiceIntentTier("paste from clipboard")).toBe("fast_tier1");
    expect(classifyVoiceIntentTier("cek klipbord")).toBe("fast_tier1");
  });

  it("routes real action, coding, OS, browser, messaging, and directive cues to agent_tier3", () => {
    const agentInputs = [
      "benerin bug login ini",
      "tolong perbaiki error build",
      "fix the failing unit test",
      "debug websocket reconnect",
      "cek error di server",
      "cek repo sekarang",
      "cek project orbis",
      "cek git status dong",
      "jalankan test backend",
      "run tests for server",
      "build aplikasi desktop",
      "commit semua perubahan",
      "push ke remote branch",
      "buat file konfigurasi baru",
      "bikin file test",
      "edit file orbisVoice",
      "ubah kode auth",
      "refactor service ini",
      "buka browser dan cek localhost",
      "cari di web dokumentasi effect",
      "browse docs.t3.codes",
      "buka app Spotify",
      "buka aplikasi Finder",
      "tutup app Notes",
      "kirim ke whatsapp laporan hari ini",
      "kirim ke telegram hasil test",
      "carikan file invoice di downloads",
      "transfer file ke device lain",
      "suruh agent kerjakan migrasi",
      "kerjain task backlog ini",
      "tolong kerjakan PR review",
      "audit security endpoint ini",
      "deploy ke production",
      "buat pull request baru",
      "buat pr untuk branch ini",
      "/goal selesaikan migrasi v2",
      "/pipeline full-review",
      "/role security cek endpoint",
      "@coder implement dark mode",
      "@architect desain schema baru",
      "@debugger cari root cause",
      "@reviewer review diff ini",
      "@security audit auth",
    ];
    for (const input of agentInputs) {
      expect(classifyVoiceIntentTier(input)).toBe("agent_tier3");
    }
  });

  it("routes general conversational queries and empty input to quick_tier2", () => {
    expect(classifyVoiceIntentTier("")).toBe("quick_tier2");
    expect(classifyVoiceIntentTier("   ")).toBe("quick_tier2");
    expect(classifyVoiceIntentTier("Jelaskan arsitektur WebSocket")).toBe("quick_tier2");
    expect(classifyVoiceIntentTier("What is the difference between TCP and UDP?")).toBe(
      "quick_tier2",
    );
    expect(classifyVoiceIntentTier("Halo Orbis, apa kabar hari ini?")).toBe("quick_tier2");
  });
});

describe("parseVoiceApprovalDecision", () => {
  it("recognizes Indonesian and English accept phrases", () => {
    for (const phrase of [
      "ya",
      "Iya!",
      "yup.",
      "Yes",
      "ok",
      "oke",
      "Okay!",
      "lanjut",
      "lanjutkan",
      "setuju",
      "approve",
      "go ahead",
      "proceed",
      "gas",
      "boleh",
      "silakan",
      "ya, lanjutkan!",
      "ok go ahead please",
    ]) {
      expect(parseVoiceApprovalDecision(phrase)).toBe("accept");
    }
  });

  it("recognizes Indonesian and English decline phrases", () => {
    for (const phrase of [
      "tidak",
      "nggak",
      "gak",
      "ga",
      "jangan",
      "batal",
      "batalkan",
      "tolak",
      "No.",
      "nope",
      "cancel",
      "deny",
      "decline",
      "reject",
      "stop",
      "berhenti",
      "tidak, batalkan!",
      "no thanks",
    ]) {
      expect(parseVoiceApprovalDecision(phrase)).toBe("decline");
    }
  });

  it("returns null for ambiguous, unrelated, or >5-word utterances", () => {
    expect(parseVoiceApprovalDecision("")).toBeNull();
    expect(parseVoiceApprovalDecision("   ")).toBeNull();
    expect(parseVoiceApprovalDecision("mungkin nanti dulu")).toBeNull();
    expect(parseVoiceApprovalDecision("ya tapi jangan dijalankan")).toBeNull();
    expect(parseVoiceApprovalDecision("yes no maybe")).toBeNull();
    expect(parseVoiceApprovalDecision("ok explain what that command does")).toBeNull();
    expect(parseVoiceApprovalDecision("ya lanjutkan saja tapi tunggu sebentar dong")).toBeNull();
    expect(parseVoiceApprovalDecision("yes please go ahead and run it now")).toBeNull();
  });
});

describe("isHallucinatedTranscript", () => {
  it("flags empty, 1-char, pure punctuation, music notes, and non-speech tags", () => {
    for (const input of [
      "",
      "   ",
      ".",
      "a",
      "1",
      "...",
      "?!—",
      "♪",
      "♫",
      "♪ music ♪",
      "[BLANK_AUDIO]",
      "(music)",
      "[applause]",
      "(silence)",
      "[inaudible]",
      "(no speech)",
      "[BLANK_AUDIO] (silence)",
      "(music) ...",
    ]) {
      expect(isHallucinatedTranscript(input)).toBe(true);
    }
  });

  it("preserves normal short replies and real utterances", () => {
    for (const input of ["ya", "no", "ok", "stop", "orbis", "Cek git status.", "orbis (test)"]) {
      expect(isHallucinatedTranscript(input)).toBe(false);
    }
  });
});

describe("detectMixedOrIndonesianLanguage", () => {
  it("classifies pure Indonesian, pure English, and mixed code-switching", () => {
    expect(detectMixedOrIndonesianLanguage("Tolong catat pengeluaran kopi hari ini ya")).toBe("id");
    expect(detectMixedOrIndonesianLanguage("What is on my schedule tomorrow morning?")).toBe("en");
    expect(detectMixedOrIndonesianLanguage("Tolong check schedule meeting hari ini for me")).toBe(
      "mixed",
    );
    expect(detectMixedOrIndonesianLanguage("")).toBe("en");
  });
});

describe("buildOrbisConversationPrompt", () => {
  it("omits conversation_history when empty and includes bounded recent turns otherwise", () => {
    const empty = buildOrbisConversationPrompt([], "Halo Orbis");
    expect(empty).not.toContain("<conversation_history>");
    expect(empty).toContain("<user_message>\nHalo Orbis\n</user_message>");

    const history = Array.from({ length: ORBIS_VOICE_MAX_HISTORY_TURNS + 3 }, (_, idx) => [
      { role: "user" as const, text: `pesan user ${idx}` },
      { role: "assistant" as const, text: `balasan orbis ${idx}` },
    ]).flat();

    const prompt = buildOrbisConversationPrompt(history, "lanjutkan yang tadi");
    expect(prompt).toContain("<conversation_history>");
    expect(prompt).not.toContain("pesan user 0");
    expect(prompt).not.toContain("pesan user 2");
    expect(prompt).toContain("User: pesan user 3");
    expect(prompt).toContain("Orbis: balasan orbis 12");
    expect(prompt).toContain("<user_message>\nlanjutkan yang tadi\n</user_message>");
  });
});

describe("parseOrbisVoiceWorkflowIntent", () => {
  it("parses Indonesian and English named workflow triggers", () => {
    expect(parseOrbisVoiceWorkflowIntent("jalankan workflow morning brief")).toEqual({
      kind: "run_workflow",
      query: "morning brief",
    });
    expect(parseOrbisVoiceWorkflowIntent("jalanin automasi daily digest")).toEqual({
      kind: "run_workflow",
      query: "daily digest",
    });
    expect(parseOrbisVoiceWorkflowIntent("run workflow morning brief")).toEqual({
      kind: "run_workflow",
      query: "morning brief",
    });
    expect(parseOrbisVoiceWorkflowIntent("trigger automation pr diagnose")).toEqual({
      kind: "run_workflow",
      query: "pr diagnose",
    });
    expect(parseOrbisVoiceWorkflowIntent("execute flow expense digest")).toEqual({
      kind: "run_workflow",
      query: "expense digest",
    });
    expect(parseOrbisVoiceWorkflowIntent('tolong jalankan workflow: "repo sync"!')).toEqual({
      kind: "run_workflow",
      query: "repo sync",
    });
  });

  it("returns null when workflow query is empty or utterance is unrelated", () => {
    expect(parseOrbisVoiceWorkflowIntent("")).toBeNull();
    expect(parseOrbisVoiceWorkflowIntent("   ")).toBeNull();
    expect(parseOrbisVoiceWorkflowIntent("jalankan workflow")).toBeNull();
    expect(parseOrbisVoiceWorkflowIntent("jalanin automasi   ")).toBeNull();
    expect(parseOrbisVoiceWorkflowIntent("run automation")).toBeNull();
    expect(parseOrbisVoiceWorkflowIntent("execute flow ...")).toBeNull();
    expect(parseOrbisVoiceWorkflowIntent("jalankan test backend")).toBeNull();
    expect(parseOrbisVoiceWorkflowIntent("kirim ke whatsapp laporan hari ini")).toBeNull();
  });

  it("parses WhatsApp bot pause, resume, and away mode in Indonesian and English", () => {
    for (const phrase of [
      "pause whatsapp bot",
      "pause wa bot",
      "matikan bot wa",
      "jeda bot whatsapp",
      "hentikan bot wa",
    ]) {
      expect(parseOrbisVoiceWorkflowIntent(phrase)).toEqual({
        kind: "whatsapp_bot_mode",
        action: "pause",
      });
    }

    for (const phrase of [
      "resume whatsapp bot",
      "resume wa bot",
      "hidupkan bot wa",
      "nyalakan bot whatsapp",
      "aktifkan lagi bot wa",
    ]) {
      expect(parseOrbisVoiceWorkflowIntent(phrase)).toEqual({
        kind: "whatsapp_bot_mode",
        action: "resume",
      });
    }

    expect(parseOrbisVoiceWorkflowIntent("turn on whatsapp away mode")).toEqual({
      kind: "whatsapp_bot_mode",
      action: "away",
    });
    expect(parseOrbisVoiceWorkflowIntent("mode away wa")).toEqual({
      kind: "whatsapp_bot_mode",
      action: "away",
    });
  });

  it("parses and clamps away mode duration in hours and minutes", () => {
    expect(parseOrbisVoiceWorkflowIntent("nyalakan mode away wa 2 jam")).toEqual({
      kind: "whatsapp_bot_mode",
      action: "away",
      durationMinutes: 120,
    });
    expect(parseOrbisVoiceWorkflowIntent("aktifkan mode away whatsapp 30 menit")).toEqual({
      kind: "whatsapp_bot_mode",
      action: "away",
      durationMinutes: 30,
    });
    expect(parseOrbisVoiceWorkflowIntent("enable wa away mode for 2 hours")).toEqual({
      kind: "whatsapp_bot_mode",
      action: "away",
      durationMinutes: 120,
    });
    expect(parseOrbisVoiceWorkflowIntent("set whatsapp away mode 1 hour")).toEqual({
      kind: "whatsapp_bot_mode",
      action: "away",
      durationMinutes: 60,
    });
    expect(parseOrbisVoiceWorkflowIntent("nyalakan mode away wa 48 jam")).toEqual({
      kind: "whatsapp_bot_mode",
      action: "away",
      durationMinutes: 1440,
    });
    expect(parseOrbisVoiceWorkflowIntent("aktifkan mode away wa 0 menit")).toEqual({
      kind: "whatsapp_bot_mode",
      action: "away",
      durationMinutes: 1,
    });
  });

  it("routes workflow and WhatsApp bot intents to fast_tier1 in classifyVoiceIntentTier", () => {
    for (const phrase of [
      "jalankan workflow morning brief",
      "jalanin automasi daily digest",
      "run workflow morning brief",
      "trigger automation pr diagnose",
      "execute flow expense digest",
      "pause whatsapp bot",
      "matikan bot wa",
      "resume wa bot",
      "aktifkan lagi bot wa",
      "nyalakan mode away wa 2 jam",
      "enable wa away mode for 2 hours",
      "mode away wa",
    ]) {
      expect(classifyVoiceIntentTier(phrase)).toBe("fast_tier1");
    }
  });
});
