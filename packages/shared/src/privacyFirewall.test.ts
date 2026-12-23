import { DEFAULT_PRIVACY_FIREWALL, type PrivacyFirewallConfig } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  evaluateContactPrivacyZone,
  isPrivacyFirewallPaused,
  maskUrlQuerySecrets,
  normalizePrivacyContactIdentifier,
  scrubSensitiveContent,
} from "./privacyFirewall.ts";

function makeConfig(overrides: Partial<PrivacyFirewallConfig> = {}): PrivacyFirewallConfig {
  return {
    ...DEFAULT_PRIVACY_FIREWALL,
    ...overrides,
  };
}

describe("normalizePrivacyContactIdentifier", () => {
  it("normalizes phone numbers, WhatsApp JIDs, @lid, @g.us, and display labels", () => {
    expect(normalizePrivacyContactIdentifier("+62 812-3456-7890")).toBe("6281234567890");
    expect(normalizePrivacyContactIdentifier("6281234567890:12@s.whatsapp.net")).toBe(
      "6281234567890",
    );
    expect(normalizePrivacyContactIdentifier("1234567890:1@LID")).toBe("1234567890@lid");
    expect(normalizePrivacyContactIdentifier("120363000123456:0@G.US")).toBe(
      "120363000123456@g.us",
    );
    expect(normalizePrivacyContactIdentifier("  Family Group  ")).toBe("family group");
    expect(normalizePrivacyContactIdentifier("   ")).toBe("");
  });
});

describe("isPrivacyFirewallPaused", () => {
  it("handles paused flags and expiration timestamps", () => {
    const now = Date.parse("2026-12-23T10:00:00.000Z");
    expect(isPrivacyFirewallPaused({ paused: false, pausedUntil: null }, now)).toBe(false);
    expect(isPrivacyFirewallPaused({ paused: true, pausedUntil: null }, now)).toBe(true);
    expect(
      isPrivacyFirewallPaused({ paused: true, pausedUntil: "2026-12-23T10:30:00.000Z" }, now),
    ).toBe(true);
    expect(
      isPrivacyFirewallPaused({ paused: true, pausedUntil: "2026-12-23T09:59:59.000Z" }, now),
    ).toBe(false);
    expect(isPrivacyFirewallPaused({ paused: true, pausedUntil: "not-a-date" }, now)).toBe(true);
  });
});

describe("evaluateContactPrivacyZone", () => {
  it("blocks everything when paused (Rule 1)", () => {
    const result = evaluateContactPrivacyZone({
      chatId: "120363000123456@g.us",
      senderId: "6281234567890@s.whatsapp.net",
      config: makeConfig({
        paused: true,
        pausedUntil: null,
        captureWorkWhatsAppContext: true,
        workAllowlist: ["120363000123456@g.us"],
      }),
    });
    expect(result).toEqual({
      zone: "never_read",
      allowed: false,
      reason: "Privacy firewall ingestion is paused.",
    });
  });

  it("enforces neverReadContacts over workAllowlist (Rule 2)", () => {
    const result = evaluateContactPrivacyZone({
      chatId: "120363000123456@g.us",
      senderId: "6281234567890:2@s.whatsapp.net",
      groupName: "Engineering Sync",
      config: makeConfig({
        captureWorkWhatsAppContext: true,
        neverReadContacts: ["+62 812-3456-7890"],
        workAllowlist: ["120363000123456@g.us", "Engineering Sync"],
      }),
    });
    expect(result).toEqual({
      zone: "never_read",
      allowed: false,
      reason: "Blocked by Never-Read private contact/family zone.",
    });

    const groupMatch = evaluateContactPrivacyZone({
      chatId: "120363999000@g.us",
      groupName: "Family Group",
      config: makeConfig({
        captureWorkWhatsAppContext: true,
        neverReadContacts: ["family group"],
        workAllowlist: ["120363999000@g.us"],
      }),
    });
    expect(groupMatch.zone).toBe("never_read");
    expect(groupMatch.allowed).toBe(false);
  });

  it("allows opt-in workAllowlist when captureWorkWhatsAppContext is true (Rule 3) and defaults to deny (Rule 4)", () => {
    const allowlisted = evaluateContactPrivacyZone({
      chatId: "120363000123456@g.us",
      senderId: "628111111111@s.whatsapp.net",
      groupName: "Orbis Core",
      config: makeConfig({
        captureWorkWhatsAppContext: true,
        workAllowlist: ["120363000123456@g.us"],
      }),
    });
    expect(allowlisted).toEqual({
      zone: "work_allowlist",
      allowed: true,
      reason: "Allowed by opt-in work allowlist.",
    });

    const disabledContext = evaluateContactPrivacyZone({
      chatId: "120363000123456@g.us",
      config: makeConfig({
        captureWorkWhatsAppContext: false,
        workAllowlist: ["120363000123456@g.us"],
      }),
    });
    expect(disabledContext).toEqual({
      zone: "work_allowlist",
      allowed: false,
      reason: "Not in opt-in work allowlist.",
    });

    const unlisted = evaluateContactPrivacyZone({
      chatId: "120363999888@g.us",
      senderName: "Random Contact",
      config: makeConfig({
        captureWorkWhatsAppContext: true,
        workAllowlist: ["120363000123456@g.us"],
      }),
    });
    expect(unlisted).toEqual({
      zone: "work_allowlist",
      allowed: false,
      reason: "Not in opt-in work allowlist.",
    });
  });
});

describe("scrubSensitiveContent", () => {
  it("redacts API secrets, passwords, OTPs, and PINs", () => {
    const pem =
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAtest\n-----END RSA PRIVATE KEY-----";
    const input = [
      pem,
      "Authorization: Bearer abcdefghijklmnop123456",
      "openai=sk-proj-1234567890abcdef123456",
      "github=ghp_1234567890abcdefghij123456",
      "google=AIzaSyDaGmWKa4JsXZ-HjGw7ISLn_3namBG",
      "slack=xoxb-1234567890-abcdef",
      "aws=AKIAIOSFODNN7EXAMPLE",
      "kata sandi: RahasiaKu99!",
      "password=hunter2",
      "Kode OTP kamu adalah 482910 jangan dishare",
      "918273 is your verification code",
      "PIN ATM saya 4829",
    ].join("\n");

    const result = scrubSensitiveContent(input);
    expect(result.hadRedactions).toBe(true);
    expect(result.redactedCategories).toEqual(["API_SECRET", "PASSWORD", "OTP", "PIN"]);
    expect(result.scrubbedText).not.toContain("MIIEowIBAAKCAQEAtest");
    expect(result.scrubbedText).not.toContain("abcdefghijklmnop123456");
    expect(result.scrubbedText).not.toContain("sk-proj-");
    expect(result.scrubbedText).not.toContain("ghp_1234");
    expect(result.scrubbedText).not.toContain("AIzaSy");
    expect(result.scrubbedText).not.toContain("xoxb-");
    expect(result.scrubbedText).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(result.scrubbedText).not.toContain("RahasiaKu99!");
    expect(result.scrubbedText).not.toContain("hunter2");
    expect(result.scrubbedText).not.toContain("482910");
    expect(result.scrubbedText).not.toContain("918273");
    expect(result.scrubbedText).not.toContain("4829");
    expect(result.scrubbedText).toContain("[REDACTED:API_SECRET]");
    expect(result.scrubbedText).toContain("kata sandi: [REDACTED:PASSWORD]");
    expect(result.scrubbedText).toContain("Kode OTP kamu adalah [REDACTED:OTP]");
    expect(result.scrubbedText).toContain("[REDACTED:OTP] is your verification code");
    expect(result.scrubbedText).toContain("PIN ATM saya [REDACTED:PIN]");
  });

  it("redacts Luhn-valid payment cards, Indonesian NIK/KTP, NPWP, bank accounts, and strict medical IDs", () => {
    const input = [
      "Card: 4532 0151 1283 0366",
      "NIK: 3273011505950001",
      "Standalone NIK 3171010101900001",
      "NPWP: 01.234.567.8-901.000",
      "BCA 1234567890",
      "IBAN DE89 3704 0044 0532 0130 00",
      "No. RM: RM-2026-8812",
      "Diagnosis: Type 2 diabetes",
    ].join("\n");

    const strictResult = scrubSensitiveContent(input, { strict: true });
    expect(strictResult.redactedCategories).toEqual([
      "NPWP",
      "KTP_NIK",
      "CARD_NUMBER",
      "BANK_ACCOUNT",
      "MEDICAL_PRIVATE",
    ]);
    expect(strictResult.scrubbedText).not.toContain("4532 0151 1283 0366");
    expect(strictResult.scrubbedText).not.toContain("3273011505950001");
    expect(strictResult.scrubbedText).not.toContain("3171010101900001");
    expect(strictResult.scrubbedText).not.toContain("01.234.567.8-901.000");
    expect(strictResult.scrubbedText).not.toContain("1234567890");
    expect(strictResult.scrubbedText).not.toContain("DE89 3704");
    expect(strictResult.scrubbedText).not.toContain("RM-2026-8812");
    expect(strictResult.scrubbedText).not.toContain("Type 2 diabetes");

    const nonStrictResult = scrubSensitiveContent(
      "Standalone 3171010101900001\nDiagnosis: Type 2 diabetes",
      { strict: false },
    );
    expect(nonStrictResult.hadRedactions).toBe(false);
    expect(nonStrictResult.scrubbedText).toContain("3171010101900001");
    expect(nonStrictResult.scrubbedText).toContain("Type 2 diabetes");
  });

  it("produces zero false positives on normal bilingual messages and non-Luhn numbers", () => {
    const safeMessages = [
      "beli kopi 35rb",
      "transfer gaji 5jt",
      "bayar listrik 450rb",
      "meeting jam 2 siang",
      "beli obat flu 25rb",
      "order #123456",
      "hubungi 6281234567890 atau 0812345678901",
      "not a card 4532 0151 1283 0367",
      "timestamp 1798000000000",
    ];
    for (const msg of safeMessages) {
      const res = scrubSensitiveContent(msg, { strict: true });
      expect(res.hadRedactions, `Unexpected redaction for "${msg}"`).toBe(false);
      expect(res.redactedCategories).toEqual([]);
      expect(res.scrubbedText).toBe(msg);
    }
  });
});

describe("maskUrlQuerySecrets", () => {
  it("masks basic-auth passwords and query parameter values while keeping host, path, and keys", () => {
    expect(
      maskUrlQuerySecrets(
        "https://alice:supersecret@cal.example.com/dav/user/calendar.ics?token=abc123&ctz=Asia%2FJakarta",
      ),
    ).toBe("https://alice:***@cal.example.com/dav/user/calendar.ics?token=***&ctz=***");
    expect(maskUrlQuerySecrets("https://cal.example.com/public.ics")).toBe(
      "https://cal.example.com/public.ics",
    );
    expect(maskUrlQuerySecrets("  ")).toBe("");
  });
});
