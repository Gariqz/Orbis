import { describe, expect, it } from "vite-plus/test";
import * as DateTime from "effect/DateTime";
import { DEFAULT_WHATSAPP_AUTO_REPLY, type WhatsAppAutoReplyConfig } from "@t3tools/contracts";

import {
  buildPersonaSystemPrompt,
  coalesceIncomingMessages,
  detectEscalationRisk,
  isWithinAwayHours,
  matchFaqFastRule,
  resolveEffectiveContactMode,
} from "./whatsappBot.ts";

function localDateAtHour(hour: number, minute = 0): Date {
  const date = DateTime.toDate(DateTime.makeUnsafe(Date.UTC(2026, 11, 25, 0, 0)));
  date.setHours(hour, minute, 0, 0);
  return date;
}

describe("isWithinAwayHours", () => {
  it("returns false when schedule is disabled", () => {
    expect(
      isWithinAwayHours({ enabled: false, startHour: 22, endHour: 8 }, localDateAtHour(23)),
    ).toBe(false);
  });

  it("handles overnight wrap schedules such as 22 to 8", () => {
    const schedule = { enabled: true, startHour: 22, endHour: 8 };
    expect(isWithinAwayHours(schedule, localDateAtHour(21, 59))).toBe(false);
    expect(isWithinAwayHours(schedule, localDateAtHour(22, 0))).toBe(true);
    expect(isWithinAwayHours(schedule, localDateAtHour(23, 30))).toBe(true);
    expect(isWithinAwayHours(schedule, localDateAtHour(0, 0))).toBe(true);
    expect(isWithinAwayHours(schedule, localDateAtHour(7, 59))).toBe(true);
    expect(isWithinAwayHours(schedule, localDateAtHour(8, 0))).toBe(false);
  });

  it("handles same-day schedules such as 9 to 17", () => {
    const schedule = { enabled: true, startHour: 9, endHour: 17 };
    expect(isWithinAwayHours(schedule, localDateAtHour(8))).toBe(false);
    expect(isWithinAwayHours(schedule, localDateAtHour(9))).toBe(true);
    expect(isWithinAwayHours(schedule, localDateAtHour(16))).toBe(true);
    expect(isWithinAwayHours(schedule, localDateAtHour(17))).toBe(false);
  });

  it("treats equal start and end hours as always away when enabled", () => {
    expect(
      isWithinAwayHours({ enabled: true, startHour: 0, endHour: 0 }, localDateAtHour(14)),
    ).toBe(true);
  });
});

describe("resolveEffectiveContactMode", () => {
  const baseConfig: WhatsAppAutoReplyConfig = {
    ...DEFAULT_WHATSAPP_AUTO_REPLY,
    enabled: true,
    defaultMode: "draft-approval",
  };

  it("returns off when disabled globally or for disallowed groups", () => {
    expect(
      resolveEffectiveContactMode(
        { ...baseConfig, enabled: false },
        { jid: "628123456789@s.whatsapp.net" },
        false,
        false,
        localDateAtHour(12),
      ),
    ).toBe("off");

    expect(
      resolveEffectiveContactMode(
        { ...baseConfig, allowGroups: false },
        { jid: "120363000000@g.us" },
        true,
        false,
        localDateAtHour(12),
      ),
    ).toBe("off");

    expect(
      resolveEffectiveContactMode(
        { ...baseConfig, allowGroups: true },
        { jid: "120363000000@g.us" },
        true,
        false,
        localDateAtHour(12),
      ),
    ).toBe("draft-approval");
  });

  it("matches contact rules by name, jid, and normalized phone digits", () => {
    const config: WhatsAppAutoReplyConfig = {
      ...baseConfig,
      contactRules: [
        { id: "r1", contactMatch: "Boss", mode: "off" },
        { id: "r2", contactMatch: "0812-3456-7890", mode: "auto-reply" },
      ],
    };

    expect(
      resolveEffectiveContactMode(
        config,
        { jid: "628111111@s.whatsapp.net", name: "Big Boss" },
        false,
        false,
        localDateAtHour(10),
      ),
    ).toBe("off");

    expect(
      resolveEffectiveContactMode(
        config,
        { jid: "6281234567890@s.whatsapp.net", name: "Client" },
        false,
        false,
        localDateAtHour(10),
      ),
    ).toBe("auto-reply");
  });

  it("resolves away-only mode using away hours and calendar busy state", () => {
    const config: WhatsAppAutoReplyConfig = {
      ...baseConfig,
      defaultMode: "away-only",
      awaySchedule: {
        enabled: true,
        startHour: 22,
        endHour: 8,
        respectCalendarBusy: true,
      },
    };

    expect(
      resolveEffectiveContactMode(
        config,
        { jid: "62812345678@s.whatsapp.net" },
        false,
        false,
        localDateAtHour(14),
      ),
    ).toBe("off");

    expect(
      resolveEffectiveContactMode(
        config,
        { jid: "62812345678@s.whatsapp.net" },
        false,
        false,
        localDateAtHour(23),
      ),
    ).toBe("auto-reply");

    expect(
      resolveEffectiveContactMode(
        config,
        { jid: "62812345678@s.whatsapp.net" },
        false,
        true,
        localDateAtHour(14),
      ),
    ).toBe("auto-reply");

    expect(
      resolveEffectiveContactMode(
        {
          ...config,
          awaySchedule: { ...config.awaySchedule, respectCalendarBusy: false },
        },
        { jid: "62812345678@s.whatsapp.net" },
        false,
        true,
        localDateAtHour(14),
      ),
    ).toBe("off");
  });
});

describe("matchFaqFastRule", () => {
  it("supports exact, contains, and bounded regex rules while skipping disabled rules", () => {
    const rules = [
      {
        id: "disabled",
        keywords: ["jam buka"],
        matchMode: "contains" as const,
        replyText: "Old",
        enabled: false,
      },
      {
        id: "exact-ping",
        keywords: ["harga"],
        matchMode: "exact" as const,
        replyText: "Daftar harga mulai Rp50.000.",
        enabled: true,
      },
      {
        id: "contains-hours",
        keywords: ["jam buka", "operasional"],
        matchMode: "contains" as const,
        replyText: "Buka Senin-Jumat 09.00-17.00 WIB.",
        enabled: true,
      },
      {
        id: "regex-order",
        keywords: ["^order\\s+#?\\d{3,6}$"],
        matchMode: "regex" as const,
        replyText: "Kami cek nomor order Anda sebentar ya.",
        enabled: true,
      },
    ];

    expect(matchFaqFastRule("  HARGA ", rules)?.replyText).toBe("Daftar harga mulai Rp50.000.");
    expect(matchFaqFastRule("berapa harga paketnya?", rules)).toBeNull();
    expect(matchFaqFastRule("Kak jam buka hari ini sampai jam berapa?", rules)?.rule.id).toBe(
      "contains-hours",
    );
    expect(matchFaqFastRule("order #1234", rules)?.rule.id).toBe("regex-order");
  });

  it("rejects unsafe or oversized regex patterns without throwing", () => {
    const unsafeRules = [
      {
        id: "redos",
        keywords: ["(a+)+b"],
        matchMode: "regex" as const,
        replyText: "Unsafe",
        enabled: true,
      },
      {
        id: "too-long",
        keywords: ["a".repeat(121)],
        matchMode: "regex" as const,
        replyText: "Long",
        enabled: true,
      },
      {
        id: "invalid",
        keywords: ["[unclosed"],
        matchMode: "regex" as const,
        replyText: "Invalid",
        enabled: true,
      },
    ];

    expect(matchFaqFastRule("aaaaaaaaaaaaaaaaaaaaaaaaac", unsafeRules)).toBeNull();
    expect(matchFaqFastRule("a".repeat(121), unsafeRules)).toBeNull();
    expect(matchFaqFastRule("[unclosed", unsafeRules)).toBeNull();
  });
});

describe("detectEscalationRisk", () => {
  const keywords = DEFAULT_WHATSAPP_AUTO_REPLY.escalationKeywords;

  it("detects Indonesian and English sensitive escalation keywords", () => {
    expect(detectEscalationRisk("Tolong kirim kode OTP saya dong", keywords)).toEqual({
      escalate: true,
      matchedKeyword: "otp",
    });
    expect(detectEscalationRisk("Sudah ditransfer ke rekening BCA ya", keywords)).toEqual({
      escalate: true,
      matchedKeyword: "transfer",
    });
    expect(detectEscalationRisk("Saya mau komplain soal refund pesanan", keywords).escalate).toBe(
      true,
    );
    expect(detectEscalationRisk("PIN: 123456", keywords)).toEqual({
      escalate: true,
      matchedKeyword: "pin",
    });
  });

  it("avoids false positives on short terms inside unrelated words", () => {
    expect(detectEscalationRisk("Pintu kantor masih tutup?", keywords)).toEqual({
      escalate: false,
    });
    expect(detectEscalationRisk("Lagi shopping di mall nih, hotspot nyala", keywords)).toEqual({
      escalate: false,
    });
  });
});

describe("coalesceIncomingMessages", () => {
  it("drops blank bubbles and joins non-empty bubbles with newlines", () => {
    expect(
      coalesceIncomingMessages([
        { text: "  Halo kak  ", messageType: "text" },
        { text: "   ", messageType: "text" },
        { text: "", messageType: "audio" },
        { text: "Mau tanya harga paket", messageType: "text" },
      ]),
    ).toBe("Halo kak\nMau tanya harga paket");
  });

  it("returns empty string when all bubbles are blank", () => {
    expect(coalesceIncomingMessages([{ text: "  " }, { text: "" }])).toBe("");
  });
});

describe("buildPersonaSystemPrompt", () => {
  it("generates Orbis-branded prompts without em dashes across all presets", () => {
    const presets = [
      "personal-assistant",
      "customer-support",
      "out-of-office",
      "lead-capture",
      "custom",
    ] as const;

    for (const preset of presets) {
      const prompt = buildPersonaSystemPrompt(preset, "Selalu sebutkan jam kerja.", "Budi");
      expect(prompt).toContain("Orbis");
      expect(prompt).toContain("Budi");
      expect(prompt).toContain("Selalu sebutkan jam kerja.");
      expect(prompt).not.toContain("—");
    }
  });
});
