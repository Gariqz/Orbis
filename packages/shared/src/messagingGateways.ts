import type {
  MessagingGatewayChannel,
  MessagingGatewayChannelBinding,
  MessagingGatewaysConfig,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

const PAIRING_CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const PAIRING_CODE_LENGTH = 6;

export function normalizePhoneNumber(raw: string): string {
  const withoutJid = raw.trim().replace(/@(?:s\.whatsapp\.net|lid|g\.us)$/i, "");
  const withoutDevice = withoutJid.replace(/:\d+$/, "");
  return withoutDevice.replace(/[^0-9]/g, "");
}

function normalizeLid(raw: string): string {
  return raw.trim().toLowerCase().replace(/@lid$/i, "").replace(/:\d+$/, "");
}

export function isWhatsAppGroupJid(jid: string): boolean {
  return jid.trim().toLowerCase().endsWith("@g.us");
}

export type GatewayIncomingCommand =
  | { readonly kind: "pair"; readonly code: string }
  | { readonly kind: "new_thread" }
  | { readonly kind: "stop" }
  | { readonly kind: "diff" }
  | { readonly kind: "verify" }
  | { readonly kind: "worktree"; readonly enabled: boolean | null; readonly invalid?: true }
  | { readonly kind: "threads" }
  | { readonly kind: "switch_thread"; readonly query: string }
  | { readonly kind: "list_projects" }
  | { readonly kind: "switch_project"; readonly query: string }
  | { readonly kind: "approve"; readonly requestId: string | null }
  | { readonly kind: "deny"; readonly requestId: string | null }
  | { readonly kind: "cron_list" }
  | { readonly kind: "remind"; readonly when: string; readonly prompt: string }
  | { readonly kind: "cron_run"; readonly target: string }
  | { readonly kind: "cron_pause"; readonly target: string }
  | { readonly kind: "cron_resume"; readonly target: string }
  | {
      readonly kind: "backlog";
      readonly subcommand: "list" | "add" | "cancel";
      readonly arg?: string;
    }
  | {
      readonly kind: "hooks";
      readonly subcommand: "list" | "on" | "off";
      readonly target?: string;
    }
  | { readonly kind: "status" }
  | { readonly kind: "voice"; readonly modeOrPrompt: string }
  | { readonly kind: "recap"; readonly periodText: string }
  | { readonly kind: "undo"; readonly targetId: string }
  | { readonly kind: "move"; readonly targetId: string; readonly destination: string }
  | { readonly kind: "recall"; readonly query: string }
  | { readonly kind: "brief" }
  | { readonly kind: "clip"; readonly text: string }
  | { readonly kind: "bills" }
  | { readonly kind: "help" }
  | { readonly kind: "prompt"; readonly text: string };

export type ParsedReminderSpec =
  | { readonly kind: "once"; readonly runAtIso: string; readonly prompt: string }
  | {
      readonly kind: "fixed_time";
      readonly timeOfDay: string;
      readonly weekdays?: ReadonlyArray<number>;
      readonly prompt: string;
    }
  | { readonly kind: "error"; readonly message: string };

const RELATIVE_DURATION_MS: Readonly<Record<string, number>> = {
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
};

const REMIND_PREFIX_PATTERN = /^\/remind(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/i;
const TIME_OF_DAY_PATTERN = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const RELATIVE_LEADING_PATTERN = /^(?:(in)\s+)?(\d+)([smhdw])(?:\s+([\s\S]*))?$/i;
const KEYWORD_TIME_LEADING_PATTERN =
  /^(daily|weekdays|tomorrow)\s+([01]?\d:[0-5]\d)(?:\s+([\s\S]*))?$/i;
const BARE_TIME_LEADING_PATTERN = /^([01]?\d:[0-5]\d)(?:\s+([\s\S]*))?$/;

const WEEKDAYS_MON_TO_FRI: ReadonlyArray<number> = [1, 2, 3, 4, 5];

function padTwo(value: number): string {
  return String(value).padStart(2, "0");
}

function splitReminderInput(raw: string): { readonly when: string; readonly prompt: string } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { when: "", prompt: "" };
  }
  const keywordMatch = KEYWORD_TIME_LEADING_PATTERN.exec(trimmed);
  if (keywordMatch !== null) {
    return {
      when: `${keywordMatch[1]!.toLowerCase()} ${keywordMatch[2]!}`,
      prompt: (keywordMatch[3] ?? "").trim(),
    };
  }
  const relMatch = RELATIVE_LEADING_PATTERN.exec(trimmed);
  if (relMatch !== null) {
    const prefix = relMatch[1] ? "in " : "";
    return {
      when: `${prefix}${relMatch[2]!}${relMatch[3]!.toLowerCase()}`,
      prompt: (relMatch[4] ?? "").trim(),
    };
  }
  const bareTimeMatch = BARE_TIME_LEADING_PATTERN.exec(trimmed);
  if (bareTimeMatch !== null) {
    return {
      when: bareTimeMatch[1]!,
      prompt: (bareTimeMatch[2] ?? "").trim(),
    };
  }
  return { when: trimmed, prompt: "" };
}

export function parseReminderSpec(rawText: string, nowMs: number): ParsedReminderSpec {
  const trimmed = rawText.trim();
  const remindPrefix = REMIND_PREFIX_PATTERN.exec(trimmed);
  const body =
    remindPrefix !== null && trimmed.toLowerCase().startsWith("/remind")
      ? (remindPrefix[1] ?? "").trim()
      : trimmed;

  if (body.length === 0) {
    return {
      kind: "error",
      message:
        "Usage: /remind <when> <prompt> (e.g. in 15m, 45m, 08:00, tomorrow 09:00, daily 08:00, weekdays 09:00)",
    };
  }

  const keywordMatch = KEYWORD_TIME_LEADING_PATTERN.exec(body);
  if (keywordMatch !== null) {
    const keyword = keywordMatch[1]!.toLowerCase();
    const timeMatch = TIME_OF_DAY_PATTERN.exec(keywordMatch[2]!);
    const prompt = (keywordMatch[3] ?? "").trim();
    if (timeMatch === null) {
      return {
        kind: "error",
        message: "Invalid time format. Use HH:MM (24-hour), e.g. 08:00 or 14:30.",
      };
    }
    if (prompt.length === 0) {
      return {
        kind: "error",
        message: "Missing reminder prompt. Usage: /remind <when> <prompt>",
      };
    }
    const hour = Number(timeMatch[1]);
    const minute = Number(timeMatch[2]);
    const timeOfDay = `${padTwo(hour)}:${padTwo(minute)}`;
    if (keyword === "daily") {
      return { kind: "fixed_time", timeOfDay, prompt };
    }
    if (keyword === "weekdays") {
      return { kind: "fixed_time", timeOfDay, weekdays: WEEKDAYS_MON_TO_FRI, prompt };
    }
    const nowZoned = DateTime.makeZonedUnsafe(nowMs, { timeZone: DateTime.zoneMakeLocal() });
    const tomorrowRun = DateTime.mutate(DateTime.add(nowZoned, { days: 1 }), (date) =>
      date.setUTCHours(hour, minute, 0, 0),
    );
    return { kind: "once", runAtIso: DateTime.formatIso(tomorrowRun), prompt };
  }

  const relMatch = RELATIVE_LEADING_PATTERN.exec(body);
  if (relMatch !== null) {
    const amount = Number.parseInt(relMatch[2]!, 10);
    const unit = relMatch[3]!.toLowerCase();
    const prompt = (relMatch[4] ?? "").trim();
    const unitMs = RELATIVE_DURATION_MS[unit];
    if (!Number.isFinite(amount) || amount <= 0 || unitMs === undefined) {
      return {
        kind: "error",
        message: "Reminder delay must be a positive duration (e.g. 15m, 2h, 1d).",
      };
    }
    if (prompt.length === 0) {
      return {
        kind: "error",
        message: "Missing reminder prompt. Usage: /remind <when> <prompt>",
      };
    }
    return {
      kind: "once",
      runAtIso: DateTime.formatIso(DateTime.makeUnsafe(nowMs + amount * unitMs)),
      prompt,
    };
  }

  const bareTimeMatch = BARE_TIME_LEADING_PATTERN.exec(body);
  if (bareTimeMatch !== null) {
    const timeMatch = TIME_OF_DAY_PATTERN.exec(bareTimeMatch[1]!);
    const prompt = (bareTimeMatch[2] ?? "").trim();
    if (timeMatch === null) {
      return {
        kind: "error",
        message: "Invalid time format. Use HH:MM (24-hour), e.g. 08:00 or 14:30.",
      };
    }
    if (prompt.length === 0) {
      return {
        kind: "error",
        message: "Missing reminder prompt. Usage: /remind <when> <prompt>",
      };
    }
    const hour = Number(timeMatch[1]);
    const minute = Number(timeMatch[2]);
    const nowZoned = DateTime.makeZonedUnsafe(nowMs, { timeZone: DateTime.zoneMakeLocal() });
    const todayCandidate = DateTime.mutate(nowZoned, (date) =>
      date.setUTCHours(hour, minute, 0, 0),
    );
    const target =
      DateTime.toEpochMillis(todayCandidate) > nowMs
        ? todayCandidate
        : DateTime.mutate(DateTime.add(nowZoned, { days: 1 }), (date) =>
            date.setUTCHours(hour, minute, 0, 0),
          );
    return { kind: "once", runAtIso: DateTime.formatIso(target), prompt };
  }

  return {
    kind: "error",
    message:
      "Invalid reminder schedule. Use e.g. in 15m, 45m, 2h, 1d, 08:00, tomorrow 09:00, daily 08:00, or weekdays 09:00.",
  };
}

const SLASH_COMMAND_PATTERN = /^\/([A-Za-z0-9_-]+)(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/;

export function parseGatewayIncomingCommand(rawText: string): GatewayIncomingCommand | null {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) return null;

  const match = SLASH_COMMAND_PATTERN.exec(trimmed);
  if (match === null) {
    return { kind: "prompt", text: trimmed };
  }

  const command = match[1]!.toLowerCase();
  const arg = (match[2] ?? "").trim();

  switch (command) {
    case "pair":
      return { kind: "pair", code: arg };
    case "new":
      return { kind: "new_thread" };
    case "stop":
    case "cancel":
    case "interrupt":
      return { kind: "stop" };
    case "diff":
      return { kind: "diff" };
    case "verify":
      return { kind: "verify" };
    case "worktree": {
      if (arg.length === 0) {
        return { kind: "worktree", enabled: null };
      }
      const normalized = arg.toLowerCase();
      if (normalized === "on") {
        return { kind: "worktree", enabled: true };
      }
      if (normalized === "off") {
        return { kind: "worktree", enabled: false };
      }
      return { kind: "worktree", enabled: null, invalid: true };
    }
    case "threads":
      return { kind: "threads" };
    case "switch":
      return { kind: "switch_thread", query: arg };
    case "projects":
      return { kind: "list_projects" };
    case "project":
      return { kind: "switch_project", query: arg };
    case "approve":
      return { kind: "approve", requestId: arg.length > 0 ? arg : null };
    case "deny":
      return { kind: "deny", requestId: arg.length > 0 ? arg : null };
    case "cron":
    case "crons":
    case "schedules":
      return { kind: "cron_list" };
    case "remind": {
      const { when, prompt } = splitReminderInput(arg);
      return { kind: "remind", when, prompt };
    }
    case "run":
      return { kind: "cron_run", target: arg };
    case "pause":
      return { kind: "cron_pause", target: arg };
    case "resume":
      return { kind: "cron_resume", target: arg };
    case "backlog": {
      if (arg.length === 0) {
        return { kind: "backlog", subcommand: "list" };
      }
      const subMatch = /^(\S+)(?:\s+([\s\S]*))?$/.exec(arg);
      const sub = (subMatch?.[1] ?? "").toLowerCase();
      const rest = (subMatch?.[2] ?? "").trim();
      if (sub === "list" && rest.length === 0) {
        return { kind: "backlog", subcommand: "list" };
      }
      if (sub === "add") {
        return rest.length > 0
          ? { kind: "backlog", subcommand: "add", arg: rest }
          : { kind: "backlog", subcommand: "add" };
      }
      if (sub === "cancel") {
        return rest.length > 0
          ? { kind: "backlog", subcommand: "cancel", arg: rest }
          : { kind: "backlog", subcommand: "cancel" };
      }
      return { kind: "backlog", subcommand: "list", arg };
    }
    case "hooks": {
      if (arg.length === 0) {
        return { kind: "hooks", subcommand: "list" };
      }
      const subMatch = /^(\S+)(?:\s+([\s\S]*))?$/.exec(arg);
      const sub = (subMatch?.[1] ?? "").toLowerCase();
      const rest = (subMatch?.[2] ?? "").trim();
      if (sub === "list" && rest.length === 0) {
        return { kind: "hooks", subcommand: "list" };
      }
      if (sub === "on") {
        return rest.length > 0
          ? { kind: "hooks", subcommand: "on", target: rest }
          : { kind: "hooks", subcommand: "on" };
      }
      if (sub === "off") {
        return rest.length > 0
          ? { kind: "hooks", subcommand: "off", target: rest }
          : { kind: "hooks", subcommand: "off" };
      }
      return { kind: "hooks", subcommand: "list", target: arg };
    }
    case "status":
      return { kind: "status" };
    case "voice":
      return { kind: "voice", modeOrPrompt: arg };
    case "rekap":
    case "recap":
      return { kind: "recap", periodText: arg };
    case "undo":
      return { kind: "undo", targetId: arg };
    case "recall":
      return { kind: "recall", query: arg };
    case "brief":
      return { kind: "brief" };
    case "clip":
      return { kind: "clip", text: arg };
    case "bills":
      return { kind: "bills" };
    case "move": {
      if (arg.length === 0) {
        return { kind: "move", targetId: "", destination: "" };
      }
      const moveMatch = /^(\S+)(?:\s+([\s\S]*))?$/.exec(arg);
      const firstToken = moveMatch?.[1] ?? "";
      const rest = (moveMatch?.[2] ?? "").trim();
      const looksLikeCaptureId =
        /^life-[A-Za-z0-9_-]+$/i.test(firstToken) ||
        /^[0-9a-f]{8,}(?:-[0-9a-f]+)*$/i.test(firstToken);
      if (rest.length > 0 && looksLikeCaptureId) {
        return { kind: "move", targetId: firstToken, destination: rest };
      }
      return { kind: "move", targetId: "", destination: arg };
    }
    case "help":
      return { kind: "help" };
    default:
      return { kind: "prompt", text: trimmed };
  }
}

export interface GatewaySenderIdentity {
  readonly chatId?: string | null;
  readonly channelId?: string | null;
  readonly userId?: string | null;
  readonly senderPhone?: string | null;
  readonly ownPhone?: string | null;
  readonly ownLid?: string | null;
  readonly isFromMe?: boolean | undefined;
}

function listIncludesTrimmed(
  allowlist: ReadonlyArray<string>,
  candidate: string | null | undefined,
): boolean {
  const trimmed = candidate?.trim() ?? "";
  if (trimmed.length === 0) return false;
  return allowlist.some((entry) => entry.trim() === trimmed);
}

export function isSenderAllowed(
  channel: MessagingGatewayChannel,
  config: MessagingGatewaysConfig,
  sender: GatewaySenderIdentity,
): boolean {
  switch (channel) {
    case "telegram":
      return listIncludesTrimmed(config.telegram.allowedChatIds, sender.chatId);

    case "discord": {
      if (!listIncludesTrimmed(config.discord.allowedUserIds, sender.userId)) {
        return false;
      }
      if (config.discord.allowedChannelIds.length === 0) {
        return true;
      }
      return listIncludesTrimmed(config.discord.allowedChannelIds, sender.channelId);
    }

    case "slack": {
      if (!listIncludesTrimmed(config.slack.allowedUserIds, sender.userId)) {
        return false;
      }
      if (config.slack.allowedChannelIds.length === 0) {
        return true;
      }
      return listIncludesTrimmed(config.slack.allowedChannelIds, sender.channelId);
    }

    case "whatsapp": {
      const chatIdLower = (sender.chatId ?? "").trim().toLowerCase();
      const senderPhoneLower = (sender.senderPhone ?? "").trim().toLowerCase();
      if (
        chatIdLower.includes("@g.us") ||
        senderPhoneLower.includes("@g.us") ||
        chatIdLower === "status@broadcast"
      ) {
        return false;
      }

      if (config.whatsapp.selfChatOnly) {
        if (sender.isFromMe !== true) {
          return false;
        }
        const ownNorm = normalizePhoneNumber(sender.ownPhone ?? "");
        const senderNorm = normalizePhoneNumber(sender.senderPhone ?? "");
        if (senderNorm.length > 0 && ownNorm.length > 0 && senderNorm !== ownNorm) {
          return false;
        }
        if (chatIdLower.endsWith("@lid")) {
          const chatLidNorm = normalizeLid(chatIdLower);
          const ownLidNorm = normalizeLid(sender.ownLid ?? "");
          if (ownLidNorm.length === 0 || chatLidNorm !== ownLidNorm) {
            return false;
          }
        } else if (chatIdLower.length > 0 && ownNorm.length > 0) {
          // In self-chat mode, messages sent from the user's phone to a friend carry isFromMe=true
          // with remoteJid pointing to the friend's JID; reject unless chatId matches ownPhone.
          const chatNorm = normalizePhoneNumber(sender.chatId ?? "");
          if (chatNorm.length > 0 && chatNorm !== ownNorm) {
            return false;
          }
        }
        return true;
      }

      const normalizedSender = normalizePhoneNumber(sender.senderPhone ?? "");
      if (normalizedSender.length === 0) {
        return false;
      }
      return config.whatsapp.allowedPhoneNumbers.some((entry) => {
        const normalizedEntry = normalizePhoneNumber(entry);
        return normalizedEntry.length > 0 && normalizedEntry === normalizedSender;
      });
    }
  }
}

export function resolveChannelProjectBinding(
  bindings: ReadonlyArray<MessagingGatewayChannelBinding>,
  channel: MessagingGatewayChannel,
  conversationId: string,
): MessagingGatewayChannelBinding | null {
  const trimmedTarget = conversationId.trim();
  if (trimmedTarget.length === 0) return null;

  if (channel === "whatsapp") {
    const targetLower = trimmedTarget.toLowerCase();
    const targetPhone = normalizePhoneNumber(trimmedTarget);
    const targetIsLid = targetLower.endsWith("@lid");
    for (const binding of bindings) {
      if (binding.channel !== "whatsapp") continue;
      const entryTrimmed = binding.conversationId.trim();
      if (entryTrimmed.length === 0) continue;
      const entryLower = entryTrimmed.toLowerCase();
      if (entryLower === targetLower) return binding;
      if (targetIsLid && entryLower.endsWith("@lid")) {
        if (normalizeLid(entryLower) === normalizeLid(targetLower)) return binding;
        continue;
      }
      if (!targetIsLid && !entryLower.endsWith("@lid")) {
        const entryPhone = normalizePhoneNumber(entryTrimmed);
        if (targetPhone.length > 0 && entryPhone.length > 0 && entryPhone === targetPhone) {
          return binding;
        }
      }
    }
    return null;
  }

  for (const binding of bindings) {
    if (binding.channel !== channel) continue;
    if (binding.conversationId.trim() === trimmedTarget) {
      return binding;
    }
  }
  return null;
}

export function generatePairingCode(): string {
  const bytes = new Uint8Array(PAIRING_CODE_LENGTH);
  globalThis.crypto.getRandomValues(bytes);
  let code = "";
  for (let index = 0; index < PAIRING_CODE_LENGTH; index += 1) {
    code += PAIRING_CODE_ALPHABET[bytes[index]! % PAIRING_CODE_ALPHABET.length]!;
  }
  return code;
}

function findBestSplitIndex(remaining: string, limit: number): { index: number; advance: number } {
  const paragraphWindow = remaining.slice(0, limit + 2);
  const paragraphIdx = paragraphWindow.lastIndexOf("\n\n");
  if (paragraphIdx > 0 && paragraphIdx <= limit) {
    return { index: paragraphIdx, advance: 2 };
  }
  const singleWindow = remaining.slice(0, limit + 1);
  const newlineIdx = singleWindow.lastIndexOf("\n");
  if (newlineIdx > 0) {
    return { index: newlineIdx, advance: 1 };
  }
  const spaceIdx = singleWindow.lastIndexOf(" ");
  if (spaceIdx > 0) {
    return { index: spaceIdx, advance: 1 };
  }
  // Avoid splitting a UTF-16 surrogate pair in the middle.
  const lastCode = remaining.charCodeAt(limit - 1);
  if (limit > 1 && lastCode >= 0xd800 && lastCode <= 0xdbff) {
    return { index: limit - 1, advance: 0 };
  }
  return { index: limit, advance: 0 };
}

export function chunkOutboundMessage(text: string, maxChars: number): ReadonlyArray<string> {
  if (text.length === 0) return [];
  const limit = Math.max(1, Math.floor(maxChars));
  if (text.length <= limit) return [text];

  const chunks: Array<string> = [];
  let remaining = text;
  while (remaining.length > limit) {
    const { index, advance } = findBestSplitIndex(remaining, limit);
    const chunk = remaining.slice(0, index);
    if (chunk.length > 0) {
      chunks.push(chunk);
    }
    remaining = remaining.slice(index + advance);
  }
  if (remaining.length > 0) {
    chunks.push(remaining);
  }
  return chunks;
}

export function formatGatewayApprovalPrompt(input: {
  readonly title: string;
  readonly summary: string;
  readonly riskLevel: string;
  readonly requestId: string;
  readonly supportsButtons: boolean;
}): string {
  const lines = [
    `[${input.riskLevel.toUpperCase()}] ${input.title}`,
    input.summary,
    `Request ID: ${input.requestId}`,
  ];
  if (!input.supportsButtons) {
    lines.push(`Reply with /approve ${input.requestId} or /deny ${input.requestId}`);
  }
  return lines.join("\n");
}

const UNTRUSTED_CONTROL_CHARS_PATTERN = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

export function stripUntrustedControlChars(value: string): string {
  return value.replace(UNTRUSTED_CONTROL_CHARS_PATTERN, "");
}

function escapeXmlAttribute(value: string): string {
  return stripUntrustedControlChars(value)
    .replace(/[\r\n\t]+/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .trim();
}

export function frameUntrustedText(
  tag: string,
  attrs: Readonly<Record<string, string | number | boolean | null | undefined>> | undefined,
  body: string,
): string {
  const safeTag = tag.replace(/[^A-Za-z0-9_:-]/g, "_") || "untrusted_text";
  const attrParts: Array<string> = [];
  if (attrs !== undefined) {
    for (const [rawKey, rawValue] of Object.entries(attrs)) {
      if (rawValue === undefined || rawValue === null) {
        continue;
      }
      const safeKey = rawKey.replace(/[^A-Za-z0-9_:-]/g, "_");
      if (safeKey.length === 0) {
        continue;
      }
      attrParts.push(`${safeKey}="${escapeXmlAttribute(String(rawValue))}"`);
    }
  }
  const openTag = attrParts.length > 0 ? `<${safeTag} ${attrParts.join(" ")}>` : `<${safeTag}>`;
  const cleanBody = stripUntrustedControlChars(body);
  const closingPattern = new RegExp(`</${safeTag}(\\s*)>`, "gi");
  const escapedBody = cleanBody.replace(closingPattern, `&lt;/${safeTag}$1&gt;`);
  return `${openTag}\n${escapedBody}\n</${safeTag}>`;
}

export function frameRemoteChannelMessage(
  channel: MessagingGatewayChannel | string,
  sender: string,
  text: string,
): string {
  const safeChannel = escapeXmlAttribute(channel).length > 0 ? channel : "unknown";
  const safeSender = escapeXmlAttribute(sender).length > 0 ? sender : "unknown";
  return frameUntrustedText(
    "remote_channel_message",
    {
      channel: safeChannel,
      sender: safeSender,
    },
    text,
  );
}
