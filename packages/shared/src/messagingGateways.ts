import type { MessagingGatewayChannel, MessagingGatewaysConfig } from "@t3tools/contracts";

const PAIRING_CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const PAIRING_CODE_LENGTH = 6;

export function normalizePhoneNumber(raw: string): string {
  const withoutJid = raw.trim().replace(/@(?:s\.whatsapp\.net|lid|g\.us)$/i, "");
  const withoutDevice = withoutJid.replace(/:\d+$/, "");
  return withoutDevice.replace(/[^0-9]/g, "");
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
  | { readonly kind: "status" }
  | { readonly kind: "help" }
  | { readonly kind: "prompt"; readonly text: string };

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
    case "status":
      return { kind: "status" };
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
        // In self-chat mode, messages sent from the user's phone to a friend carry isFromMe=true
        // with remoteJid pointing to the friend's JID; reject unless chatId is self or an opaque @lid.
        const chatIsPhoneJid = chatIdLower.length > 0 && !chatIdLower.endsWith("@lid");
        if (chatIsPhoneJid && ownNorm.length > 0) {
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

function escapeXmlAttribute(value: string): string {
  return value
    .replace(/[\r\n\t]+/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .trim();
}

export function frameRemoteChannelMessage(
  channel: MessagingGatewayChannel | string,
  sender: string,
  text: string,
): string {
  const safeChannel = escapeXmlAttribute(channel) || "unknown";
  const safeSender = escapeXmlAttribute(sender) || "unknown";
  const escapedBody = text.replace(
    /<\/remote_channel_message(\s*)>/gi,
    "&lt;/remote_channel_message$1&gt;",
  );
  return `<remote_channel_message channel="${safeChannel}" sender="${safeSender}">\n${escapedBody}\n</remote_channel_message>`;
}
