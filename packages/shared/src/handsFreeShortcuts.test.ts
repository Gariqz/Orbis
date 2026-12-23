import { describe, expect, it } from "vite-plus/test";
import {
  buildAndroidHttpShortcutsImportJson,
  buildIosShortcutConfig,
  normalizeCaptureBaseUrl,
} from "./handsFreeShortcuts.ts";

describe("normalizeCaptureBaseUrl", () => {
  it("trims whitespace and strips trailing slashes from valid http/https URLs", () => {
    expect(normalizeCaptureBaseUrl("  https://orbis.example.com///  ")).toBe(
      "https://orbis.example.com",
    );
    expect(normalizeCaptureBaseUrl("http://192.168.1.20:3773/")).toBe("http://192.168.1.20:3773");
    expect(normalizeCaptureBaseUrl("https://orbis.example.com/proxy/")).toBe(
      "https://orbis.example.com/proxy",
    );
  });

  it("rejects empty, malformed, unsupported-scheme, credentialed, and query/hash URLs", () => {
    expect(() => normalizeCaptureBaseUrl("   ")).toThrow(/empty/i);
    expect(() => normalizeCaptureBaseUrl("not-a-url")).toThrow(/valid http or https/i);
    expect(() => normalizeCaptureBaseUrl("ftp://orbis.example.com")).toThrow(/http or https/i);
    expect(() => normalizeCaptureBaseUrl("ws://orbis.example.com")).toThrow(/http or https/i);
    expect(() => normalizeCaptureBaseUrl("https://user:pass@orbis.example.com")).toThrow(
      /credentials/i,
    );
    expect(() => normalizeCaptureBaseUrl("https://user@orbis.example.com")).toThrow(/credentials/i);
    expect(() => normalizeCaptureBaseUrl("https://orbis.example.com?foo=bar")).toThrow(/query/i);
    expect(() => normalizeCaptureBaseUrl("https://orbis.example.com#section")).toThrow(/fragment/i);
  });
});

describe("buildIosShortcutConfig", () => {
  it("builds text mode config with placeholder token when bearerToken is omitted or blank", () => {
    const config = buildIosShortcutConfig({ baseUrl: "https://orbis.tailnet.ts.net/" });
    expect(config.endpointUrl).toBe("https://orbis.tailnet.ts.net/api/capture/text");
    expect(config.method).toBe("POST");
    expect(config.headers).toEqual({
      Authorization: "Bearer <PASTE_TOKEN>",
      "Content-Type": "application/json",
    });
    expect(config.bodyTemplate).toBe('{"text":"<Dictated Text>","source":"http_text"}');
    expect(config.spokenResponseField).toBe("spokenReply");
    expect(config.siriTriggerPhrases).toEqual(["Orbis", "Catat di Orbis", "Note in Orbis"]);
    expect(config.curlSnippet).toContain(
      "curl -X POST 'https://orbis.tailnet.ts.net/api/capture/text'",
    );
    expect(config.curlSnippet).toContain("-H 'Authorization: Bearer <PASTE_TOKEN>'");
    expect(config.curlSnippet).toContain('-d \'{"text":"<Dictated Text>","source":"http_text"}\'');

    const joinedInstructions = config.instructions.join("\n");
    for (const surface of [
      "Hey Siri, Orbis",
      "Action Button",
      "Double Back Tap",
      "Lock Screen widget",
      "AirPods",
      "Apple Watch",
      "CarPlay",
    ]) {
      expect(joinedInstructions).toContain(surface);
    }

    const blankTokenConfig = buildIosShortcutConfig({
      baseUrl: "https://orbis.tailnet.ts.net",
      bearerToken: "   ",
    });
    expect(blankTokenConfig.headers.Authorization).toBe("Bearer <PASTE_TOKEN>");
  });

  it("builds voice mode config targeting /api/capture/voice with multipart audio field", () => {
    const config = buildIosShortcutConfig({
      baseUrl: "http://100.64.0.2:3773/",
      bearerToken: "tok_demo_123",
      mode: "voice",
    });
    expect(config.endpointUrl).toBe("http://100.64.0.2:3773/api/capture/voice");
    expect(config.method).toBe("POST");
    expect(config.headers).toEqual({ Authorization: "Bearer tok_demo_123" });
    expect(config.bodyTemplate).toContain("audio");
    expect(config.spokenResponseField).toBe("spokenReply");
    expect(config.curlSnippet).toContain("curl -X POST 'http://100.64.0.2:3773/api/capture/voice'");
    expect(config.curlSnippet).toContain("-H 'Authorization: Bearer tok_demo_123'");
    expect(config.curlSnippet).toContain("-F 'audio=@recording.m4a'");
  });
});

describe("buildAndroidHttpShortcutsImportJson", () => {
  it("outputs pretty-printed JSON for text capture with categories, variables, and TTS handling", () => {
    const raw = buildAndroidHttpShortcutsImportJson({
      baseUrl: "https://orbis.example.com/",
    });
    expect(raw).toContain("\n  ");

    const parsed = JSON.parse(raw) as {
      categories: Array<{
        id: string;
        name: string;
        shortcuts: Array<{
          id: string;
          name: string;
          method: string;
          url: string;
          headers: Array<{ key: string; value: string }>;
          requestBodyType: string;
          bodyContent: string;
          responseHandling: { uiType: string };
          codeOnSuccess: string;
        }>;
      }>;
      variables: Array<{ id: string; key: string; type: string }>;
    };

    expect(parsed.categories).toHaveLength(1);
    expect(parsed.variables.map((variable) => variable.key)).toContain("orbis_text");

    const shortcut = parsed.categories[0]!.shortcuts[0]!;
    expect(shortcut.name).toBe("Orbis Text Capture");
    expect(shortcut.method).toBe("POST");
    expect(shortcut.url).toBe("https://orbis.example.com/api/capture/text");
    expect(shortcut.headers).toEqual([
      { key: "Authorization", value: "Bearer <PASTE_TOKEN>" },
      { key: "Content-Type", value: "application/json" },
    ]);
    expect(shortcut.requestBodyType).toBe("custom_text");
    expect(JSON.parse(shortcut.bodyContent)).toEqual({
      text: "{{orbis_text}}",
      source: "http_text",
    });
    expect(shortcut.responseHandling.uiType).toBe("dialog");
    expect(shortcut.codeOnSuccess).toContain("spokenReply");
    expect(shortcut.codeOnSuccess).toContain("summary");
    expect(shortcut.codeOnSuccess).toContain("speak(");
  });

  it("outputs voice capture shortcut with custom name, bearer token, and multipart audio param", () => {
    const raw = buildAndroidHttpShortcutsImportJson({
      baseUrl: "http://192.168.1.50:3773",
      bearerToken: "android_tok",
      mode: "voice",
      name: "Quick Orbis Voice",
    });
    const parsed = JSON.parse(raw) as {
      categories: Array<{
        shortcuts: Array<{
          name: string;
          method: string;
          url: string;
          headers: Array<{ key: string; value: string }>;
          requestBodyType: string;
          parameters: Array<{ key: string; type: string }>;
          codeOnSuccess: string;
        }>;
      }>;
      variables: unknown[];
    };

    expect(parsed.variables).toEqual([]);
    const shortcut = parsed.categories[0]!.shortcuts[0]!;
    expect(shortcut.name).toBe("Quick Orbis Voice");
    expect(shortcut.method).toBe("POST");
    expect(shortcut.url).toBe("http://192.168.1.50:3773/api/capture/voice");
    expect(shortcut.headers).toEqual([{ key: "Authorization", value: "Bearer android_tok" }]);
    expect(shortcut.requestBodyType).toBe("form_data");
    expect(shortcut.parameters).toEqual([
      { key: "audio", type: "file", fileName: "recording.m4a" },
    ]);
    expect(shortcut.codeOnSuccess).toContain("spokenReply");
  });
});
