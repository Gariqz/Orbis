import { describe, expect, it } from "vite-plus/test";

import {
  buildSpokenDailyBrief,
  classifyLifeCaptureHeuristically,
  extractCommitments,
  extractReceiptSnap,
  formatObsidianDailyBullet,
  formatObsidianLedgerRow,
  type LearnedLifeCaptureRule,
  matchKnownProject,
  parseIndonesianAndEnglishDateTime,
  parseMoneyAmount,
} from "./lifeCaptureParser.ts";

describe("parseMoneyAmount", () => {
  it("parses Indonesian and English money formats accurately", () => {
    expect(parseMoneyAmount("beli kopi 35rb")).toEqual({
      amount: 35_000,
      currency: "IDR",
      matchedText: "35rb",
    });
    expect(parseMoneyAmount("bayar 35ribu")).toEqual({
      amount: 35_000,
      currency: "IDR",
      matchedText: "35ribu",
    });
    expect(parseMoneyAmount("parkir 35 rb")).toEqual({
      amount: 35_000,
      currency: "IDR",
      matchedText: "35 rb",
    });
    expect(parseMoneyAmount("lunch 35k")).toEqual({
      amount: 35_000,
      currency: "IDR",
      matchedText: "35k",
    });
    expect(parseMoneyAmount("bonus 2.5jt")).toEqual({
      amount: 2_500_000,
      currency: "IDR",
      matchedText: "2.5jt",
    });
    expect(parseMoneyAmount("gaji 2,5 juta")).toEqual({
      amount: 2_500_000,
      currency: "IDR",
      matchedText: "2,5 juta",
    });
    expect(parseMoneyAmount("dp masuk 2jt")).toEqual({
      amount: 2_000_000,
      currency: "IDR",
      matchedText: "2jt",
    });
    expect(parseMoneyAmount("listrik Rp 150.000")).toEqual({
      amount: 150_000,
      currency: "IDR",
      matchedText: "Rp 150.000",
    });
    expect(parseMoneyAmount("Rp150.000")).toEqual({
      amount: 150_000,
      currency: "IDR",
      matchedText: "Rp150.000",
    });
    expect(parseMoneyAmount("Rp50000")).toEqual({
      amount: 50_000,
      currency: "IDR",
      matchedText: "Rp50000",
    });
    expect(parseMoneyAmount("IDR 75000")).toEqual({
      amount: 75_000,
      currency: "IDR",
      matchedText: "IDR 75000",
    });
    expect(parseMoneyAmount("sewa 1.250.000")).toEqual({
      amount: 1_250_000,
      currency: "IDR",
      matchedText: "1.250.000",
    });
    expect(parseMoneyAmount("spent $45")).toEqual({
      amount: 45,
      currency: "USD",
      matchedText: "$45",
    });
    expect(parseMoneyAmount("coffee $12.50")).toEqual({
      amount: 12.5,
      currency: "USD",
      matchedText: "$12.50",
    });
    expect(parseMoneyAmount("domain USD 120")).toEqual({
      amount: 120,
      currency: "USD",
      matchedText: "USD 120",
    });
    expect(parseMoneyAmount("hosting €20")).toEqual({
      amount: 20,
      currency: "EUR",
      matchedText: "€20",
    });
    expect(parseMoneyAmount("EUR 20")).toEqual({
      amount: 20,
      currency: "EUR",
      matchedText: "EUR 20",
    });
    expect(parseMoneyAmount("SGD 50")).toEqual({
      amount: 50,
      currency: "SGD",
      matchedText: "SGD 50",
    });
    expect(parseMoneyAmount("lunch S$50")).toEqual({
      amount: 50,
      currency: "SGD",
      matchedText: "S$50",
    });
  });

  it("avoids false positives on times, years, dates, and phone numbers", () => {
    expect(parseMoneyAmount("jam 10:30 meeting")).toBeNull();
    expect(parseMoneyAmount("pukul 09.00 pagi")).toBeNull();
    expect(parseMoneyAmount("tahun 2026")).toBeNull();
    expect(parseMoneyAmount("2026-12-23")).toBeNull();
    expect(parseMoneyAmount("hubungi 08123456789")).toBeNull();
    expect(parseMoneyAmount("jam 10:30 beli kopi 35rb")).toEqual({
      amount: 35_000,
      currency: "IDR",
      matchedText: "35rb",
    });
  });
});

describe("parseIndonesianAndEnglishDateTime", () => {
  // Wednesday, 2026-12-23 11:00:00 +07:00 (Asia/Jakarta)
  const nowJakartaMs = Date.parse("2026-12-23T11:00:00+07:00");
  const tz = "Asia/Jakarta";

  it("parses relative ID/EN days, day-parts, explicit dates, and past-time rollover", () => {
    expect(parseIndonesianAndEnglishDateTime("besok jam 10 meeting", nowJakartaMs, tz)).toBe(
      "2026-12-24T10:00:00+07:00",
    );
    expect(parseIndonesianAndEnglishDateTime("lusa jam 7 malam dinner", nowJakartaMs, tz)).toBe(
      "2026-12-25T19:00:00+07:00",
    );
    expect(parseIndonesianAndEnglishDateTime("call at 3pm", nowJakartaMs, tz)).toBe(
      "2026-12-23T15:00:00+07:00",
    );
    expect(parseIndonesianAndEnglishDateTime("standup 15:30", nowJakartaMs, tz)).toBe(
      "2026-12-23T15:30:00+07:00",
    );
    // 09:30am and 08:00 pagi already passed relative to 11:00 -> roll to tomorrow
    expect(parseIndonesianAndEnglishDateTime("sync at 9:30am", nowJakartaMs, tz)).toBe(
      "2026-12-24T09:30:00+07:00",
    );
    expect(parseIndonesianAndEnglishDateTime("jam 8 pagi olahraga", nowJakartaMs, tz)).toBe(
      "2026-12-24T08:00:00+07:00",
    );
    expect(parseIndonesianAndEnglishDateTime("pukul 09.00", nowJakartaMs, tz)).toBe(
      "2026-12-24T09:00:00+07:00",
    );
    expect(
      parseIndonesianAndEnglishDateTime("deadline 2026-12-30 jam 14:30", nowJakartaMs, tz),
    ).toBe("2026-12-30T14:30:00+07:00");
    expect(parseIndonesianAndEnglishDateTime("hari ini jam 4 sore", nowJakartaMs, tz)).toBe(
      "2026-12-23T16:00:00+07:00",
    );
  });

  it("parses Indonesian and English weekdays", () => {
    // 2026-12-23 is Wednesday -> Friday is 2026-12-25, Monday is 2026-12-28
    expect(parseIndonesianAndEnglishDateTime("rapat jumat jam 10", nowJakartaMs, tz)).toBe(
      "2026-12-25T10:00:00+07:00",
    );
    expect(parseIndonesianAndEnglishDateTime("monday at 9:30am", nowJakartaMs, tz)).toBe(
      "2026-12-28T09:30:00+07:00",
    );
    expect(parseIndonesianAndEnglishDateTime("beli kopi 35rb", nowJakartaMs, tz)).toBeNull();
  });
});

describe("matchKnownProject", () => {
  const knownProjects = ["MI Assa’idiyyah", "Orbis", "TalentGage", "Vatou", "Vermillion", "Pro"];

  it("performs diacritic/apostrophe/punctuation-normalized fuzzy matching", () => {
    expect(matchKnownProject("update dari assa idiyyah", knownProjects)).toBe("MI Assa’idiyyah");
    expect(matchKnownProject("tagihan assaidiyyah cair", knownProjects)).toBe("MI Assa’idiyyah");
    expect(matchKnownProject("meeting MI Assa'idiyyah besok", knownProjects)).toBe(
      "MI Assa’idiyyah",
    );
    expect(matchKnownProject("deploy orbis selesai", knownProjects)).toBe("Orbis");
    expect(matchKnownProject("klien talent gage bayar dp", knownProjects)).toBe("TalentGage");
    expect(matchKnownProject("milestone talentgage kelar", knownProjects)).toBe("TalentGage");
    expect(matchKnownProject("ide untuk vatou", knownProjects)).toBe("Vatou");
    expect(matchKnownProject("update vermilion", knownProjects)).toBe("Vermillion");
    expect(matchKnownProject("update vermillion", knownProjects)).toBe("Vermillion");
  });

  it("avoids false substring collisions on short project names", () => {
    expect(matchKnownProject("progress minggu ini lancar", knownProjects)).toBeNull();
  });
});

describe("classifyLifeCaptureHeuristically", () => {
  const nowMs = Date.parse("2026-12-23T11:00:00+07:00");
  const knownProjects = ["MI Assa’idiyyah", "Orbis", "TalentGage", "Vatou", "Vermillion"];

  it("classifies all 8 kinds accurately", () => {
    const expense = classifyLifeCaptureHeuristically({
      text: "barusan beli kopi 35rb",
      nowMs,
      timeZone: "Asia/Jakarta",
      knownProjects,
    });
    expect(expense.kind).toBe("expense");
    expect(expense.amount).toBe(35_000);
    expect(expense.currency).toBe("IDR");
    expect(expense.category).toBe("food_drink");
    expect(expense.isLikelyPersonalCapture).toBe(true);

    const income = classifyLifeCaptureHeuristically({
      text: "gajian masuk 5jt",
      nowMs,
      timeZone: "Asia/Jakarta",
      knownProjects,
    });
    expect(income.kind).toBe("income");
    expect(income.amount).toBe(5_000_000);
    expect(income.category).toBe("salary");
    expect(income.isLikelyPersonalCapture).toBe(true);

    const schedule = classifyLifeCaptureHeuristically({
      text: "ingetin besok jam 10 meeting orbis",
      nowMs,
      timeZone: "Asia/Jakarta",
      knownProjects,
    });
    expect(schedule.kind).toBe("schedule");
    expect(schedule.dueAt).toBe("2026-12-24T10:00:00+07:00");
    expect(schedule.projectName).toBe("Orbis");
    expect(schedule.isLikelyPersonalCapture).toBe(true);

    const jobUpdate = classifyLifeCaptureHeuristically({
      text: "catat progress talent gage milestone selesai",
      nowMs,
      timeZone: "Asia/Jakarta",
      knownProjects,
    });
    expect(jobUpdate.kind).toBe("job_update");
    expect(jobUpdate.projectName).toBe("TalentGage");
    expect(jobUpdate.isLikelyPersonalCapture).toBe(true);

    const idea = classifyLifeCaptureHeuristically({
      text: "catat ide fitur auto digest",
      nowMs,
      timeZone: "Asia/Jakarta",
      knownProjects,
    });
    expect(idea.kind).toBe("idea");
    expect(idea.isLikelyPersonalCapture).toBe(true);

    const decision = classifyLifeCaptureHeuristically({
      text: "catat keputusan fixed pakai SQLite untuk orbis",
      nowMs,
      timeZone: "Asia/Jakarta",
      knownProjects,
    });
    expect(decision.kind).toBe("decision");
    expect(decision.projectName).toBe("Orbis");
    expect(decision.isLikelyPersonalCapture).toBe(true);

    const journal = classifyLifeCaptureHeuristically({
      text: "refleksi hari ini capek tapi bersyukur",
      nowMs,
      timeZone: "Asia/Jakarta",
      knownProjects,
    });
    expect(journal.kind).toBe("journal");
    expect(journal.isLikelyPersonalCapture).toBe(true);

    const unsorted = classifyLifeCaptureHeuristically({
      text: "halo selamat pagi",
      nowMs,
      timeZone: "Asia/Jakarta",
      knownProjects,
    });
    expect(unsorted.kind).toBe("unsorted");
    expect(unsorted.isLikelyPersonalCapture).toBe(false);
  });

  it("prioritizes learned rules (longest pattern first)", () => {
    const learnedRules: ReadonlyArray<LearnedLifeCaptureRule> = [
      {
        id: "rule-short",
        pattern: "kopi",
        targetKind: "expense",
        targetCategory: "food_drink",
      },
      {
        id: "rule-long",
        pattern: "kopi klien orbis",
        targetKind: "job_update",
        targetProjectName: "Orbis",
        targetCategory: "work_tools",
      },
    ];

    const result = classifyLifeCaptureHeuristically({
      text: "catat kopi klien orbis 50rb",
      nowMs,
      timeZone: "Asia/Jakarta",
      knownProjects,
      learnedRules,
    });
    expect(result.kind).toBe("job_update");
    expect(result.projectName).toBe("Orbis");
    expect(result.category).toBe("work_tools");
    expect(result.confidence).toBe(0.9);
    expect(result.matchedRuleId).toBe("rule-long");
    expect(result.isLikelyPersonalCapture).toBe(true);
  });

  it("never triggers gateway fast-path for coding prompts, commands, or tech questions", () => {
    const nonCaptureInputs = [
      "fix bug di ChannelGatewayService.ts",
      "fix TypeScript error in foo.ts",
      "refactor auth middleware",
      "run tests",
      "/status",
      "@coder fix lint",
      "jelasin cara kerja cron",
      "tolong cek log server",
      "deploy orbis selesai",
      "```ts\nconst price = 35000;\n```",
    ];

    for (const text of nonCaptureInputs) {
      const result = classifyLifeCaptureHeuristically({
        text,
        nowMs,
        timeZone: "Asia/Jakarta",
        knownProjects,
      });
      expect(result.isLikelyPersonalCapture).toBe(false);
    }
  });
});

describe("Obsidian formatters", () => {
  it("formats Dataview inline fields and trailing orbis-life HTML marker", () => {
    const entry = {
      id: "life-019abc",
      kind: "expense" as const,
      title: "Beli kopi 35rb",
      amount: 35_000,
      currency: "IDR",
      category: "food_drink",
      projectName: "Orbis",
      createdAt: "2026-12-23T08:56:00+07:00",
    };

    const ledgerRow = formatObsidianLedgerRow(entry);
    expect(ledgerRow).toContain("2026-12-23");
    expect(ledgerRow).toContain("[kind:: expense]");
    expect(ledgerRow).toContain("[amount:: 35000]");
    expect(ledgerRow).toContain("[currency:: IDR]");
    expect(ledgerRow).toContain("[category:: food_drink]");
    expect(ledgerRow).toContain("[project:: Orbis]");
    expect(ledgerRow).toContain("[id:: life-019abc]");
    expect(ledgerRow.endsWith("<!-- orbis-life:life-019abc -->")).toBe(true);

    const scheduleBullet = formatObsidianDailyBullet({
      id: "life-019def",
      kind: "schedule",
      title: "Meeting Orbis",
      dueAt: "2026-12-24T10:00:00+07:00",
    });
    expect(scheduleBullet.startsWith("- [ ] ")).toBe(true);
    expect(scheduleBullet).toContain("[kind:: schedule]");
    expect(scheduleBullet).toContain("[due:: 2026-12-24T10:00:00+07:00]");
    expect(scheduleBullet).toContain("[id:: life-019def]");
    expect(scheduleBullet.endsWith("<!-- orbis-life:life-019def -->")).toBe(true);
  });
});

describe("extractCommitments", () => {
  const nowJakartaMs = Date.parse("2026-12-23T11:00:00+07:00");
  const tz = "Asia/Jakarta";

  it("extracts Indonesian and English commitments with resolved due dates", () => {
    expect(
      extractCommitments("Oke, nanti gua kirim proposal ke klien besok jam 10.", nowJakartaMs, tz),
    ).toEqual([
      {
        text: "nanti gua kirim proposal ke klien besok jam 10",
        dueAtIso: "2026-12-24T10:00:00+07:00",
        confidence: expect.any(Number),
      },
    ]);

    const idMulti = extractCommitments(
      "Nanti aku kirim file desain.\nBesok gua bayar tagihan listrik.\nJangan lupa telepon dokter jam 4 sore!",
      nowJakartaMs,
      tz,
    );
    expect(idMulti).toHaveLength(3);
    expect(idMulti[0]?.text).toBe("Nanti aku kirim file desain");
    expect(idMulti[0]?.dueAtIso).toBeNull();
    expect(idMulti[1]?.text).toBe("Besok gua bayar tagihan listrik");
    expect(idMulti[1]?.dueAtIso).toBe("2026-12-24T09:00:00+07:00");
    expect(idMulti[2]?.text).toBe("Jangan lupa telepon dokter jam 4 sore");
    expect(idMulti[2]?.dueAtIso).toBe("2026-12-23T16:00:00+07:00");

    const enMulti = extractCommitments(
      "I'll send the invoice tomorrow. Remind me to call Alex at 3pm. Don't forget to review the contract.",
      nowJakartaMs,
      tz,
    );
    expect(enMulti).toHaveLength(3);
    expect(enMulti[0]?.dueAtIso).toBe("2026-12-24T09:00:00+07:00");
    expect(enMulti[1]?.dueAtIso).toBe("2026-12-23T15:00:00+07:00");
    expect(enMulti[2]?.dueAtIso).toBeNull();

    const deadline = extractCommitments("Deadline pajak 2026-12-30 jam 14:30", nowJakartaMs, tz);
    expect(deadline).toHaveLength(1);
    expect(deadline[0]?.dueAtIso).toBe("2026-12-30T14:30:00+07:00");

    const surroundingDate = extractCommitments(
      "Besok pagi, jangan lupa kirim invoice.",
      nowJakartaMs,
      tz,
    );
    expect(surroundingDate).toHaveLength(1);
    expect(surroundingDate[0]?.dueAtIso).toBe("2026-12-24T09:00:00+07:00");
  });

  it("produces zero false positives on plain statements", () => {
    expect(extractCommitments("kopi ini enak", nowJakartaMs, tz)).toEqual([]);
    expect(extractCommitments("the weather is nice", nowJakartaMs, tz)).toEqual([]);
    expect(extractCommitments("beli kopi 35rb", nowJakartaMs, tz)).toEqual([]);
    expect(extractCommitments("/remind 15m check build", nowJakartaMs, tz)).toEqual([]);
  });
});

describe("extractReceiptSnap", () => {
  it("parses multi-line Indonesian and English receipts preferring total lines", () => {
    const idReceipt = extractReceiptSnap(
      [
        "INDOMARET SUDIRMAN",
        "Struk Belanja",
        "Kopi Susu Rp 18.000",
        "Roti Rp 12.000",
        "Subtotal Rp 30.000",
        "Total Bayar Rp 35.000",
      ].join("\n"),
    );
    expect(idReceipt).toEqual({
      merchant: "INDOMARET SUDIRMAN",
      amount: 35_000,
      currency: "IDR",
      category: "food_drink",
      isReceipt: true,
      isWhiteboard: false,
    });

    const enInvoice = extractReceiptSnap(
      [
        "INVOICE #1042",
        "Acme Cloud Hosting",
        "Subtotal: $100.00",
        "Tax: $10.00",
        "Grand Total: $110.00",
      ].join("\n"),
      "USD",
    );
    expect(enInvoice).toEqual({
      merchant: "Acme Cloud Hosting",
      amount: 110,
      currency: "USD",
      category: "work_tools",
      isReceipt: true,
      isWhiteboard: false,
    });
  });

  it("parses single-line receipts and whiteboard snaps without false positives", () => {
    const single = extractReceiptSnap("struk kopi kenangan subtotal Rp 30.000 total Rp 45.000");
    expect(single).toEqual({
      merchant: "Kopi kenangan",
      amount: 45_000,
      currency: "IDR",
      category: "food_drink",
      isReceipt: true,
      isWhiteboard: false,
    });

    const whiteboard = extractReceiptSnap(
      "Whiteboard sprint planning\n- Auth refactor\n- Ship Friday",
    );
    expect(whiteboard).toEqual({
      merchant: null,
      amount: null,
      currency: null,
      category: null,
      isReceipt: false,
      isWhiteboard: true,
    });

    expect(extractReceiptSnap("beli kopi 35rb")).toBeNull();
    expect(extractReceiptSnap("halo apa kabar")).toBeNull();
  });
});

describe("buildSpokenDailyBrief", () => {
  it("builds <=360 char spoken briefs and markdown summaries in ID and EN without Jarvis", () => {
    const enBrief = buildSpokenDailyBrief({
      upcomingEvents: [
        {
          title: "Architecture Sync",
          startAt: "2026-12-23T09:30:00+07:00",
          matchedProject: "Orbis",
        },
        {
          title: "Design Review",
          startAt: "2026-12-23T14:00:00+07:00",
        },
      ],
      alerts: [{ title: "Internet bill due tomorrow" }],
      recapSummary: "Spent $45 yesterday across 3 items",
      language: "en",
    });
    expect(enBrief.spokenText.length).toBeLessThanOrEqual(360);
    expect(enBrief.spokenText).toContain("Orbis");
    expect(enBrief.spokenText).toContain("Architecture Sync (09:30)");
    expect(enBrief.spokenText.toLowerCase()).not.toContain("jarvis");
    expect(enBrief.markdownSummary).toContain("### Orbis Daily Brief");
    expect(enBrief.markdownSummary).toContain("Architecture Sync [Orbis]");
    expect(enBrief.markdownSummary.toLowerCase()).not.toContain("jarvis");

    const idBrief = buildSpokenDailyBrief({
      upcomingEvents: [
        {
          title: "Rapat jadwal proyek hari ini",
          startAt: "2026-12-23T10:00:00+07:00",
        },
      ],
      alerts: [{ title: "Tagihan listrik jatuh tempo besok" }],
      recapSummary: "Pengeluaran minggu ini Rp 250.000",
      language: "auto",
    });
    expect(idBrief.spokenText.length).toBeLessThanOrEqual(360);
    expect(idBrief.spokenText).toContain("Orbis brief:");
    expect(idBrief.markdownSummary).toContain("### Ringkasan Harian Orbis");

    const longBrief = buildSpokenDailyBrief({
      upcomingEvents: Array.from({ length: 10 }, (_, idx) => ({
        title: `Very Long Quarterly Planning Session Number ${idx + 1} With Extended Details`,
        startAt: "2026-12-23T10:00:00+07:00",
      })),
      alerts: [{ title: "Very long alert title that might otherwise push the brief past limit" }],
      recapSummary: "A".repeat(300),
      language: "en",
    });
    expect(longBrief.spokenText.length).toBeLessThanOrEqual(360);
  });
});
