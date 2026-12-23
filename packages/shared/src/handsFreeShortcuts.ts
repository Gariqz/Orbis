export type HandsFreeCaptureMode = "text" | "voice";

export interface IosShortcutConfigInput {
  readonly baseUrl: string;
  readonly bearerToken?: string | undefined;
  readonly mode?: HandsFreeCaptureMode | undefined;
}

export interface IosShortcutConfig {
  readonly endpointUrl: string;
  readonly method: "POST";
  readonly headers: Readonly<Record<string, string>>;
  readonly bodyTemplate: string;
  readonly spokenResponseField: "spokenReply";
  readonly siriTriggerPhrases: readonly string[];
  readonly instructions: readonly string[];
  readonly curlSnippet: string;
}

export interface AndroidHttpShortcutsImportInput {
  readonly baseUrl: string;
  readonly bearerToken?: string | undefined;
  readonly mode?: HandsFreeCaptureMode | undefined;
  readonly name?: string | undefined;
}

const DEFAULT_BEARER_TOKEN_PLACEHOLDER = "<PASTE_TOKEN>";
const SIRI_TRIGGER_PHRASES = ["Orbis", "Catat di Orbis", "Note in Orbis"] as const;
const TEXT_BODY_TEMPLATE = '{"text":"<Dictated Text>","source":"http_text"}';
const VOICE_BODY_TEMPLATE = 'multipart/form-data (field "audio": <Recorded Audio>)';

function resolveBearerToken(bearerToken: string | undefined): string {
  const trimmed = bearerToken?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : DEFAULT_BEARER_TOKEN_PLACEHOLDER;
}

function escapeSingleQuotedShellArg(value: string): string {
  return value.replaceAll("'", "'\\''");
}

function endpointPathForMode(mode: HandsFreeCaptureMode): string {
  return mode === "voice" ? "/api/capture/voice" : "/api/capture/text";
}

export function normalizeCaptureBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    throw new Error("Capture base URL must not be empty.");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Capture base URL must be a valid http or https URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Capture base URL must use http or https.");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("Capture base URL must not contain embedded credentials.");
  }
  if (parsed.search !== "" || parsed.hash !== "") {
    throw new Error("Capture base URL must not include a query string or fragment.");
  }
  const pathname = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${pathname}`;
}

export function buildIosShortcutConfig(input: IosShortcutConfigInput): IosShortcutConfig {
  const mode: HandsFreeCaptureMode = input.mode ?? "text";
  const baseUrl = normalizeCaptureBaseUrl(input.baseUrl);
  const endpointUrl = `${baseUrl}${endpointPathForMode(mode)}`;
  const token = resolveBearerToken(input.bearerToken);
  const authorization = `Bearer ${token}`;

  const headers: Record<string, string> =
    mode === "text"
      ? { Authorization: authorization, "Content-Type": "application/json" }
      : { Authorization: authorization };

  const bodyTemplate = mode === "text" ? TEXT_BODY_TEMPLATE : VOICE_BODY_TEMPLATE;

  const escapedUrl = escapeSingleQuotedShellArg(endpointUrl);
  const escapedAuth = escapeSingleQuotedShellArg(authorization);
  const curlSnippet =
    mode === "text"
      ? [
          `curl -X POST '${escapedUrl}' \\`,
          `  -H 'Authorization: ${escapedAuth}' \\`,
          "  -H 'Content-Type: application/json' \\",
          `  -d '${TEXT_BODY_TEMPLATE}'`,
        ].join("\n")
      : [
          `curl -X POST '${escapedUrl}' \\`,
          `  -H 'Authorization: ${escapedAuth}' \\`,
          "  -F 'audio=@recording.m4a'",
        ].join("\n");

  const captureAction =
    mode === "text"
      ? `Add "Dictate Text", then "Get Contents of URL" (POST ${endpointUrl}) with JSON body ${TEXT_BODY_TEMPLATE}.`
      : `Add "Record Audio", then "Get Contents of URL" (POST ${endpointUrl}) with Form field "audio" set to the recorded audio.`;

  const instructions = [
    `Create a new shortcut named "Orbis" (or "Catat di Orbis" / "Note in Orbis").`,
    captureAction,
    `Set header "Authorization" to "Bearer ${token}", then read "spokenReply" from the JSON response and pass it to "Speak Text".`,
    `Siri: Say "Hey Siri, Orbis" (or "Hey Siri, Catat di Orbis") to run completely hands-free.`,
    `Action Button (iPhone 15 Pro+): Settings -> Action Button -> Shortcut -> choose "Orbis".`,
    `Double Back Tap: Settings -> Accessibility -> Touch -> Back Tap -> Double Tap -> choose "Orbis".`,
    `Lock Screen widget: Customize Lock Screen -> add a Shortcuts widget or control -> select "Orbis".`,
    `AirPods: Trigger with "Hey Siri, Orbis" or press-and-hold AirPods stem while wearing them.`,
    `Apple Watch: Enable "Show on Apple Watch" in shortcut details and launch from a watch face complication or "Hey Siri, Orbis".`,
    `CarPlay: Say "Hey Siri, Orbis" or press the steering-wheel Siri button while driving; Siri reads spokenReply aloud.`,
  ];

  return {
    endpointUrl,
    method: "POST",
    headers,
    bodyTemplate,
    spokenResponseField: "spokenReply",
    siriTriggerPhrases: [...SIRI_TRIGGER_PHRASES],
    instructions,
    curlSnippet,
  };
}

export function buildAndroidHttpShortcutsImportJson(
  input: AndroidHttpShortcutsImportInput,
): string {
  const mode: HandsFreeCaptureMode = input.mode ?? "text";
  const baseUrl = normalizeCaptureBaseUrl(input.baseUrl);
  const endpointUrl = `${baseUrl}${endpointPathForMode(mode)}`;
  const token = resolveBearerToken(input.bearerToken);
  const shortcutName =
    input.name?.trim() || (mode === "voice" ? "Orbis Voice Capture" : "Orbis Text Capture");

  const headers =
    mode === "text"
      ? [
          { key: "Authorization", value: `Bearer ${token}` },
          { key: "Content-Type", value: "application/json" },
        ]
      : [{ key: "Authorization", value: `Bearer ${token}` }];

  const shortcutBody =
    mode === "text"
      ? {
          requestBodyType: "custom_text",
          contentType: "application/json",
          bodyContent: JSON.stringify({
            text: "{{orbis_text}}",
            source: "http_text",
          }),
        }
      : {
          requestBodyType: "form_data",
          parameters: [
            {
              key: "audio",
              type: "file",
              fileName: "recording.m4a",
            },
          ],
        };

  const payload = {
    version: 82,
    compatibilityVersion: 82,
    categories: [
      {
        id: "orbis-capture",
        name: "Orbis",
        layoutType: "linear_list",
        shortcuts: [
          {
            id: mode === "voice" ? "orbis-voice-capture" : "orbis-text-capture",
            name: shortcutName,
            method: "POST",
            url: endpointUrl,
            headers,
            ...shortcutBody,
            responseHandling: {
              uiType: "dialog",
              successOutput: "response",
              failureOutput: "detailed",
              includeMetaInfo: false,
            },
            codeOnSuccess: [
              "try {",
              "  const data = JSON.parse(response.body);",
              "  const text = data.spokenReply || (data.entry && data.entry.title) || data.summary || response.body;",
              "  speak(text);",
              "  showToast(text);",
              "} catch (e) {",
              "  showToast(response.body);",
              "}",
            ].join("\n"),
          },
        ],
      },
    ],
    variables:
      mode === "text"
        ? [
            {
              id: "orbis-var-text",
              key: "orbis_text",
              type: "text",
              title: "What should Orbis capture?",
              flags: 0,
            },
          ]
        : [],
  };

  return JSON.stringify(payload, null, 2);
}
