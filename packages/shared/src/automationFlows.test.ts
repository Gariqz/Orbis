import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import { AutomationFlowDraft } from "@t3tools/contracts";

import {
  STARTER_AUTOMATION_FLOWS,
  compileNaturalLanguageFlowFallback,
  evaluateFlowCondition,
  interpolateFlowTemplate,
  validateAutomationHttpUrl,
  validateFolderWatchPath,
} from "./automationFlows.ts";

describe("interpolateFlowTemplate", () => {
  const context = {
    trigger: {
      senderName: "Budi",
      nested: { city: "Jakarta", score: 42, active: true },
      items: [{ sku: "INV-001" }],
      empty: null,
    },
    steps: {
      step_1: {
        output: "Summary ready",
        meta: { count: 3 },
      },
    },
  };

  it("interpolates nested trigger and step paths safely", () => {
    expect(
      interpolateFlowTemplate(
        "Halo {{trigger.senderName}} di {{trigger.nested.city}}: {{steps.step_1.output}} ({{trigger.items.0.sku}})",
        context,
      ),
    ).toBe("Halo Budi di Jakarta: Summary ready (INV-001)");
  });

  it("returns empty string for missing, null, or forbidden prototype paths", () => {
    expect(interpolateFlowTemplate("A:{{trigger.missing.deep}}", context)).toBe("A:");
    expect(interpolateFlowTemplate("B:{{trigger.empty}}", context)).toBe("B:");
    expect(interpolateFlowTemplate("C:{{steps.unknown.output}}", context)).toBe("C:");
    expect(interpolateFlowTemplate("D:{{trigger.__proto__.polluted}}", context)).toBe("D:");
    expect(interpolateFlowTemplate("E:{{trigger.constructor.name}}", context)).toBe("E:");
    expect(interpolateFlowTemplate("F:{{unknown.root}}", context)).toBe("F:");
  });

  it("formats booleans, numbers, and objects cleanly", () => {
    expect(
      interpolateFlowTemplate("{{trigger.nested.score}}|{{trigger.nested.active}}", context),
    ).toBe("42|true");
    expect(interpolateFlowTemplate("{{steps.step_1.meta}}", context)).toBe('{"count":3}');
  });
});

describe("evaluateFlowCondition", () => {
  const context = {
    trigger: {
      text: "Urgent: Invoice #2026 total is 1500000 IDR",
      amount: 1500000,
      amountText: "250.5",
      blank: "   ",
      zero: 0,
    },
    steps: {
      step_fetch: {
        output: "Promo discount 20% active today",
      },
    },
  };

  it("evaluates contains, not_contains, equals, gt, lt, and exists operators", () => {
    expect(
      evaluateFlowCondition(
        { field: "trigger.text", operator: "contains", value: "invoice" },
        context,
      ),
    ).toBe(true);
    expect(
      evaluateFlowCondition(
        { field: "steps.step_fetch.output", operator: "not_contains", value: "sold out" },
        context,
      ),
    ).toBe(true);
    expect(
      evaluateFlowCondition(
        { field: "steps.step_fetch.output", operator: "not_contains", value: "discount" },
        context,
      ),
    ).toBe(false);
    expect(
      evaluateFlowCondition({ field: "trigger.zero", operator: "equals", value: "0" }, context),
    ).toBe(true);
    expect(
      evaluateFlowCondition({ field: "trigger.amount", operator: "gt", value: "1000000" }, context),
    ).toBe(true);
    expect(
      evaluateFlowCondition({ field: "trigger.amountText", operator: "lt", value: "300" }, context),
    ).toBe(true);
    expect(
      evaluateFlowCondition({ field: "trigger.text", operator: "lt", value: "100" }, context),
    ).toBe(false);
    expect(
      evaluateFlowCondition({ field: "{{trigger.text}}", operator: "exists", value: "" }, context),
    ).toBe(true);
    expect(
      evaluateFlowCondition({ field: "trigger.blank", operator: "exists", value: "" }, context),
    ).toBe(false);
    expect(
      evaluateFlowCondition({ field: "trigger.missing", operator: "exists", value: "" }, context),
    ).toBe(false);
  });

  it("evaluates regex safely and rejects ReDoS or oversized patterns", () => {
    expect(
      evaluateFlowCondition(
        { field: "trigger.text", operator: "regex", value: "invoice\\s+#\\d{4}" },
        context,
      ),
    ).toBe(true);

    const longTextContext = {
      trigger: { text: `${"a".repeat(2500)}needle` },
      steps: {},
    };
    expect(
      evaluateFlowCondition(
        { field: "trigger.text", operator: "regex", value: "needle" },
        longTextContext,
      ),
    ).toBe(false);

    for (const unsafePattern of [
      "(a+)+b",
      "(a|aa)+",
      "([a-z]+)*",
      "((a)+)+",
      "a++",
      "(foo)\\1",
      "[unclosed",
      "a".repeat(121),
    ]) {
      expect(
        evaluateFlowCondition(
          { field: "trigger.text", operator: "regex", value: unsafePattern },
          { trigger: { text: "aaaaaaaaaaaaaaaaaaaaac" }, steps: {} },
        ),
      ).toBe(false);
    }
  });
});

describe("validateAutomationHttpUrl", () => {
  it("accepts public http and https URLs", () => {
    const res = validateAutomationHttpUrl("https://api.example.com/v1/hooks?ok=1");
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.url.hostname).toBe("api.example.com");
    }
  });

  it("blocks non-http(s) schemes, cloud metadata, and private RFC1918 networks", () => {
    for (const blocked of [
      "",
      "not a url",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "ftp://example.com/file",
      "http://169.254.169.254/latest/meta-data/",
      "http://[::ffff:169.254.169.254]/latest/meta-data/",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://10.0.0.1/internal",
      "http://172.16.10.5/internal",
      "http://192.168.1.10/admin",
      "http://0.0.0.0:3000/",
    ]) {
      expect(validateAutomationHttpUrl(blocked).ok).toBe(false);
      expect(validateAutomationHttpUrl(blocked, { allowLocalhost: true }).ok).toBe(false);
    }
  });

  it("blocks localhost by default and allows explicit localhost when allowLocalhost is true", () => {
    expect(validateAutomationHttpUrl("http://localhost:3000/hook").ok).toBe(false);
    expect(validateAutomationHttpUrl("http://127.0.0.1:8080/hook").ok).toBe(false);

    expect(
      validateAutomationHttpUrl("http://localhost:3000/hook", { allowLocalhost: true }).ok,
    ).toBe(true);
    expect(
      validateAutomationHttpUrl("http://127.0.0.1:8080/hook", { allowLocalhost: true }).ok,
    ).toBe(true);
  });
});

describe("validateFolderWatchPath", () => {
  it("accepts user folders and normalizes trailing slashes", () => {
    expect(validateFolderWatchPath("~/Downloads/")).toEqual({
      ok: true,
      normalized: "~/Downloads",
    });
    expect(validateFolderWatchPath("/Users/orbis/Documents/Invoices/")).toEqual({
      ok: true,
      normalized: "/Users/orbis/Documents/Invoices",
    });
    expect(validateFolderWatchPath("C:\\Users\\orbis\\Downloads\\")).toEqual({
      ok: true,
      normalized: "C:/Users/orbis/Downloads",
    });
  });

  it("rejects empty paths, filesystem roots, and sensitive system directories", () => {
    for (const unsafePath of [
      "",
      "   ",
      "/",
      "\\",
      "C:",
      "C:\\",
      "C:/",
      "/System",
      "/System/Library",
      "/etc",
      "/etc/ssh",
      "/usr",
      "/bin",
      "/var",
      "/proc",
      "/sys",
      "/Users/orbis/../../etc",
      "/Users/orbis\0/Downloads",
    ]) {
      expect(validateFolderWatchPath(unsafePath).ok).toBe(false);
    }
  });
});

describe("STARTER_AUTOMATION_FLOWS", () => {
  const decodeDraft = Schema.decodeUnknownSync(AutomationFlowDraft);

  it("provides all 8 expected starter flows and each decodes cleanly via AutomationFlowDraft", () => {
    expect(STARTER_AUTOMATION_FLOWS.map((flow) => flow.id)).toEqual([
      "morning-executive-brief",
      "wa-lead-capture-obsidian",
      "downloads-invoice-parser",
      "pre-meeting-dossier",
      "pr-failure-auto-diagnose",
      "website-change-monitor",
      "daily-expense-digest",
      "away-mode-concierge",
    ]);

    for (const starter of STARTER_AUTOMATION_FLOWS) {
      const decoded = decodeDraft(starter);
      expect(decoded.name.length).toBeGreaterThan(0);
      expect(decoded.steps.length).toBeGreaterThan(0);
      const ids = new Set(decoded.steps.map((step) => step.id));
      expect(ids.size).toBe(decoded.steps.length);
      expect(JSON.stringify(starter)).not.toContain("\u2014");
    }
  });
});

describe("compileNaturalLanguageFlowFallback", () => {
  const decodeDraft = Schema.decodeUnknownSync(AutomationFlowDraft);

  it("compiles Indonesian and English natural-language prompts into valid AutomationFlowDraft DAGs", () => {
    const prompts = [
      "Setiap pagi jam 7 buat ringkasan harian lalu simpan ke Obsidian dan kirim ke WhatsApp",
      "When a WhatsApp message arrives with 'harga', extract lead to Obsidian with approval",
      "Watch Downloads folder for new PDF invoices and save summary to Obsidian notes",
      "15 minutes before every calendar meeting prepare a dossier and notify me on Slack",
      "When a GitHub PR CI fails, diagnose the failure and ask approval before posting to Discord",
      "Monitor https://example.com/pricing daily for price changes and notify Telegram",
      "On webhook trigger, post summary to API https://api.example.com/events and run shell command",
      "",
    ];

    for (const prompt of prompts) {
      const draft = compileNaturalLanguageFlowFallback(prompt);
      const decoded = decodeDraft(draft);
      expect(decoded.steps.length).toBeGreaterThan(0);
      expect(JSON.stringify(decoded)).not.toContain("\u2014");
    }

    const morningId = compileNaturalLanguageFlowFallback(prompts[0]!);
    expect(morningId.trigger.kind).toBe("schedule");
    if (morningId.trigger.kind === "schedule") {
      expect(morningId.trigger.cronExpression).toBe("0 7 * * *");
    }
    expect(morningId.steps.some((step) => step.kind === "obsidian_note")).toBe(true);
    expect(
      morningId.steps.some((step) => step.kind === "send_message" && step.channel === "whatsapp"),
    ).toBe(true);

    const waLead = compileNaturalLanguageFlowFallback(prompts[1]!);
    expect(waLead.trigger.kind).toBe("messaging");
    expect(waLead.steps.some((step) => step.kind === "approval_gate")).toBe(true);

    const pdfWatch = compileNaturalLanguageFlowFallback(prompts[2]!);
    expect(pdfWatch.trigger.kind).toBe("folder_watch");
    if (pdfWatch.trigger.kind === "folder_watch") {
      expect(pdfWatch.trigger.fileExtensions).toEqual([".pdf"]);
    }

    const preMeeting = compileNaturalLanguageFlowFallback(prompts[3]!);
    expect(preMeeting.trigger.kind).toBe("calendar_pre_meeting");

    const prFailed = compileNaturalLanguageFlowFallback(prompts[4]!);
    expect(prFailed.trigger.kind).toBe("git_event");
    if (prFailed.trigger.kind === "git_event") {
      expect(prFailed.trigger.eventKind).toBe("pr_failed");
    }

    const browserMon = compileNaturalLanguageFlowFallback(prompts[5]!);
    expect(browserMon.steps.some((step) => step.kind === "browser_task")).toBe(true);

    const shellFlow = compileNaturalLanguageFlowFallback(prompts[6]!);
    expect(shellFlow.trigger.kind).toBe("webhook");
    const shellStep = shellFlow.steps.find((step) => step.kind === "shell_cmd");
    expect(shellStep?.kind).toBe("shell_cmd");
    if (shellStep?.kind === "shell_cmd") {
      expect(shellStep.requireApproval).toBe(true);
    }
  });
});
