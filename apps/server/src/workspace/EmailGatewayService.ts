// @effect-diagnostics nodeBuiltinImport:off -- Zero-dependency RFC 3501 IMAP and RFC 5321 SMTP client over node:tls.
import * as NodeTls from "node:tls";
import {
  DEFAULT_EMAIL_GATEWAY,
  type EmailDigestItem,
  EmailDraftReply,
  EmailDraftStatus,
  type EmailGatewayDigestInput,
  type EmailGatewayDigestResult,
  type EmailGatewayDraftApproveSendInput,
  type EmailGatewayDraftApproveSendResult,
  type EmailGatewayDraftCreateInput,
  type EmailGatewayDraftCreateResult,
  type EmailGatewayDraftDismissInput,
  type EmailGatewayDraftDismissResult,
  type EmailGatewayDraftsListInput,
  type EmailGatewayDraftsListResult,
  EmailGatewayError,
  settingsSecretLiteral,
  type SettingsSecretValue,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import { frameUntrustedText, stripUntrustedControlChars } from "@t3tools/shared/messagingGateways";
import { scrubSensitiveContent } from "@t3tools/shared/privacyFirewall";
import { sanitizeEmailHeaderValue, validateEmailAddress } from "@t3tools/shared/skillForge";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import * as ServerSettings from "../serverSettings.ts";

const SOCKET_TIMEOUT_MS = 15_000;
const IMAP_SNIPPET_BYTES = 400;

export interface EmailSocketLike {
  on(event: "data", listener: (chunk: Buffer) => void): unknown;
  on(event: "error", listener: (err: Error) => void): unknown;
  on(event: "close", listener: () => void): unknown;
  removeListener(event: "data", listener: (chunk: Buffer) => void): unknown;
  removeListener(event: "error", listener: (err: Error) => void): unknown;
  removeListener(event: "close", listener: () => void): unknown;
  write(data: string | Uint8Array): unknown;
  end(): unknown;
  destroy(): unknown;
  setTimeout?(timeoutMs: number, callback?: () => void): unknown;
}

export type EmailTlsConnector = (options: {
  readonly host: string;
  readonly port: number;
  readonly servername: string;
}) => Promise<EmailSocketLike> | EmailSocketLike;

export interface EmailGatewayServiceTestOptions {
  readonly connectTls?: EmailTlsConnector | undefined;
}

export interface EmailGatewayDigestServiceResult extends EmailGatewayDigestResult {
  readonly enabled: boolean;
  readonly framedDigest?: string | undefined;
}

export interface EmailGatewayDraftCreateServiceResult extends EmailGatewayDraftCreateResult {
  readonly framedOriginalSnippet?: string | undefined;
}

const EmailDraftDbRow = Schema.Struct({
  id: Schema.String,
  uid: Schema.String,
  from_address: Schema.String,
  subject: Schema.String,
  original_snippet: Schema.String,
  draft_body: Schema.String,
  status: Schema.String,
  created_at: Schema.String,
  sent_at: Schema.NullOr(Schema.String),
});
type EmailDraftDbRow = typeof EmailDraftDbRow.Type;

const decodeEmailDraftReply = Schema.decodeUnknownEffect(EmailDraftReply);
const decodeEmailDraftRows = Schema.decodeUnknownEffect(Schema.Array(EmailDraftDbRow));
const decodeEmailDraftStatus = Schema.decodeUnknownOption(EmailDraftStatus);
const isEmailGatewayError = Schema.is(EmailGatewayError);

function toEmailGatewayError(fallback: string, cause: unknown): EmailGatewayError {
  if (isEmailGatewayError(cause)) return cause;
  return new EmailGatewayError({ message: fallback, cause });
}

function defaultTlsConnect(options: {
  readonly host: string;
  readonly port: number;
  readonly servername: string;
}): Promise<EmailSocketLike> {
  return new Promise((resolve, reject) => {
    const socket = NodeTls.connect({
      host: options.host,
      port: options.port,
      servername: options.servername,
    });
    const onError = (err: Error) => {
      socket.destroy();
      reject(err);
    };
    socket.once("error", onError);
    socket.once("secureConnect", () => {
      socket.off("error", onError);
      resolve(socket);
    });
  });
}

function escapeImapQuotedString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function extractAndValidateEmailAddress(raw: string): string | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  if (/[\r\n\0]/.test(raw)) return null;
  const trimmed = raw.trim();
  const angleMatch = /^(?:[^<>]*<([^<>]+)>)$/.exec(trimmed);
  const candidate = angleMatch ? (angleMatch[1] ?? "").trim() : trimmed;
  return validateEmailAddress(candidate) ? candidate : null;
}

function dotStuffSmtpBody(body: string): string {
  const normalized = body.replace(/\r?\n/g, "\r\n");
  return normalized
    .split("\r\n")
    .map((line) => (line.startsWith(".") ? `.${line}` : line))
    .join("\r\n");
}

function decodeMimeHeaderWord(input: string): string {
  return input.replace(
    /=\?([A-Za-z0-9_-]+)\?([BQbq])\?([^?]*)\?=/g,
    (_full, charset: string, encoding: string, payload: string) => {
      try {
        const lowerCharset = charset.toLowerCase();
        if (lowerCharset !== "utf-8" && lowerCharset !== "utf8" && lowerCharset !== "us-ascii") {
          return _full;
        }
        if (encoding.toUpperCase() === "B") {
          return Buffer.from(payload, "base64").toString("utf8");
        }
        const bytes: Array<number> = [];
        const underscored = payload.replace(/_/g, " ");
        for (let i = 0; i < underscored.length; i += 1) {
          if (underscored[i] === "=" && /^[0-9A-Fa-f]{2}$/.test(underscored.slice(i + 1, i + 3))) {
            bytes.push(Number.parseInt(underscored.slice(i + 1, i + 3), 16));
            i += 2;
          } else {
            const buf = Buffer.from(underscored[i]!, "utf8");
            for (const b of buf) bytes.push(b);
          }
        }
        return Buffer.from(bytes).toString("utf8");
      } catch {
        return _full;
      }
    },
  );
}

function parseEmailHeadersBlock(rawHeaders: string): {
  readonly from: string;
  readonly subject: string;
  readonly date: string;
} {
  const unfolded = rawHeaders.replace(/\r?\n[ \t]+/g, " ");
  let from = "";
  let subject = "";
  let date = "";
  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = decodeMimeHeaderWord(line.slice(colon + 1).trim());
    if (key === "from" && from.length === 0) from = val;
    else if (key === "subject" && subject.length === 0) subject = val;
    else if (key === "date" && date.length === 0) date = val;
  }
  return {
    from: from.slice(0, 320),
    subject: subject.slice(0, 500),
    date: date.slice(0, 120),
  };
}

const RFC_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const RFC_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function formatRfc2822UtcDate(now: DateTime.Utc): string {
  const parts = DateTime.toPartsUtc(now);
  const pad2 = (n: number) => String(n).padStart(2, "0");
  const weekday = RFC_WEEKDAYS[parts.weekDay] ?? "Thu";
  const month = RFC_MONTHS[parts.month - 1] ?? "Jan";
  return `${weekday}, ${pad2(parts.day)} ${month} ${parts.year} ${pad2(parts.hour)}:${pad2(parts.minute)}:${pad2(parts.second)} +0000`;
}

class SocketProtocolReader {
  private readonly socket: EmailSocketLike;
  private buffer: Buffer = Buffer.alloc(0);
  private closed = false;
  private socketError: Error | null = null;
  private waiter: (() => void) | null = null;

  constructor(socket: EmailSocketLike) {
    this.socket = socket;
    socket.on("data", this.onData);
    socket.on("error", this.onError);
    socket.on("close", this.onClose);
    socket.setTimeout?.(SOCKET_TIMEOUT_MS, () => {
      this.onError(new Error("Email socket timed out."));
    });
  }

  private readonly onData = (chunk: Buffer) => {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    this.wake();
  };

  private readonly onError = (err: Error) => {
    this.socketError = err;
    this.wake();
  };

  private readonly onClose = () => {
    this.closed = true;
    this.wake();
  };

  private wake() {
    const resolve = this.waiter;
    if (resolve !== null) {
      this.waiter = null;
      resolve();
    }
  }

  dispose() {
    this.socket.removeListener("data", this.onData);
    this.socket.removeListener("error", this.onError);
    this.socket.removeListener("close", this.onClose);
  }

  private async waitForMore(): Promise<void> {
    if (this.socketError !== null) {
      throw this.socketError;
    }
    if (this.closed) {
      throw new Error("Socket closed unexpectedly.");
    }
    await new Promise<void>((resolve, reject) => {
      const onWake = () => {
        if (this.socketError !== null) {
          reject(this.socketError);
          return;
        }
        if (this.closed) {
          reject(new Error("Socket closed unexpectedly."));
          return;
        }
        resolve();
      };
      this.waiter = onWake;
    });
  }

  async readLine(): Promise<string> {
    while (true) {
      const lfIndex = this.buffer.indexOf(0x0a);
      if (lfIndex !== -1) {
        const lineEnd = lfIndex > 0 && this.buffer[lfIndex - 1] === 0x0d ? lfIndex - 1 : lfIndex;
        const line = this.buffer.subarray(0, lineEnd).toString("utf8");
        this.buffer = this.buffer.subarray(lfIndex + 1);
        return line;
      }
      await this.waitForMore();
    }
  }

  async readExactBytes(byteLength: number): Promise<string> {
    while (this.buffer.length < byteLength) {
      await this.waitForMore();
    }
    const slice = this.buffer.subarray(0, byteLength).toString("utf8");
    this.buffer = this.buffer.subarray(byteLength);
    return slice;
  }
}

interface ImapFetchResponse {
  readonly headerLinePrefix: string;
  readonly literals: ReadonlyArray<{ readonly label: string; readonly value: string }>;
}

async function readImapUntaggedCommandResponse(
  reader: SocketProtocolReader,
  tag: string,
): Promise<{
  readonly status: "OK" | "NO" | "BAD";
  readonly statusLine: string;
  readonly lines: ReadonlyArray<string>;
  readonly fetches: ReadonlyArray<ImapFetchResponse>;
}> {
  const lines: Array<string> = [];
  const fetches: Array<ImapFetchResponse> = [];

  while (true) {
    let line = await reader.readLine();
    const literalMatch = /\{(\d+)\}\+?$/.exec(line);
    if (literalMatch) {
      const literals: Array<{ readonly label: string; readonly value: string }> = [];
      const textParts: Array<string> = [line];
      let currentLine = line;
      while (true) {
        const m = /\{(\d+)\}\+?$/.exec(currentLine);
        if (!m) break;
        const byteCount = Number.parseInt(m[1]!, 10);
        const literalValue = await reader.readExactBytes(byteCount);
        literals.push({ label: currentLine, value: literalValue });
        currentLine = await reader.readLine();
        textParts.push(currentLine);
      }
      const joined = textParts.join(" ");
      lines.push(joined);
      if (/^\*\s+\d+\s+FETCH\b/i.test(joined)) {
        fetches.push({ headerLinePrefix: joined, literals });
      }
      continue;
    }

    lines.push(line);
    if (/^\*\s+\d+\s+FETCH\b/i.test(line)) {
      fetches.push({ headerLinePrefix: line, literals: [] });
      continue;
    }

    const taggedRegex = new RegExp(`^${tag}\\s+(OK|NO|BAD)(?:\\s+(.*))?$`, "i");
    const taggedMatch = taggedRegex.exec(line);
    if (taggedMatch) {
      return {
        status: taggedMatch[1]!.toUpperCase() as "OK" | "NO" | "BAD",
        statusLine: taggedMatch[2] ?? "",
        lines,
        fetches,
      };
    }
  }
}

function extractDigestItemFromFetch(fetch: ImapFetchResponse): EmailDigestItem | null {
  const uidMatch = /\bUID\s+(\d+)\b/i.exec(fetch.headerLinePrefix);
  const seqMatch = /^\*\s+(\d+)\s+FETCH\b/i.exec(fetch.headerLinePrefix);
  const uid = uidMatch?.[1] ?? seqMatch?.[1] ?? "";
  if (uid.length === 0) return null;

  let rawHeaders = "";
  let rawText = "";
  for (const literal of fetch.literals) {
    const labelUpper = literal.label.toUpperCase();
    if (labelUpper.includes("HEADER.FIELDS") || labelUpper.includes("RFC822.HEADER")) {
      rawHeaders = literal.value;
    } else if (labelUpper.includes("BODY[TEXT]") || labelUpper.includes("TEXT")) {
      rawText = literal.value;
    } else if (rawHeaders.length === 0) {
      rawHeaders = literal.value;
    } else if (rawText.length === 0) {
      rawText = literal.value;
    }
  }

  const parsedHeaders = parseEmailHeadersBlock(rawHeaders);
  const rawSnippet = rawText.replace(/\s+/g, " ").trim().slice(0, 2000);
  const from = stripUntrustedControlChars(parsedHeaders.from);
  const subject = stripUntrustedControlChars(parsedHeaders.subject);
  const date = stripUntrustedControlChars(parsedHeaders.date);
  const snippet = scrubSensitiveContent(stripUntrustedControlChars(rawSnippet), {
    strict: true,
  }).scrubbedText;
  return {
    uid,
    from,
    subject,
    date,
    snippet,
  };
}

async function readSmtpResponse(
  reader: SocketProtocolReader,
): Promise<{ readonly code: number; readonly lines: ReadonlyArray<string> }> {
  const lines: Array<string> = [];
  while (true) {
    const line = await reader.readLine();
    lines.push(line);
    const match = /^(\d{3})([ -])(.*)$/.exec(line);
    if (!match) {
      throw new Error(`Malformed SMTP response: ${line}`);
    }
    const code = Number.parseInt(match[1]!, 10);
    if (match[2] === " ") {
      return { code, lines };
    }
  }
}

export class EmailGatewayService extends Context.Service<
  EmailGatewayService,
  {
    readonly fetchDigest: (
      input?: EmailGatewayDigestInput,
    ) => Effect.Effect<EmailGatewayDigestServiceResult, EmailGatewayError>;
    readonly listDrafts: (
      input?: EmailGatewayDraftsListInput,
    ) => Effect.Effect<EmailGatewayDraftsListResult, EmailGatewayError>;
    readonly createDraft: (
      input: EmailGatewayDraftCreateInput,
    ) => Effect.Effect<EmailGatewayDraftCreateServiceResult, EmailGatewayError>;
    readonly approveAndSendDraft: (
      input: EmailGatewayDraftApproveSendInput,
    ) => Effect.Effect<EmailGatewayDraftApproveSendResult, EmailGatewayError>;
    readonly dismissDraft: (
      input: EmailGatewayDraftDismissInput,
    ) => Effect.Effect<EmailGatewayDraftDismissResult, EmailGatewayError>;
  }
>()("t3/workspace/EmailGatewayService") {}

const makeLayer = (options?: EmailGatewayServiceTestOptions) =>
  Layer.effect(
    EmailGatewayService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      const secureRandom = yield* SecureRandom.SecureRandom;
      const secretResolverOpt = yield* Effect.serviceOption(SecretResolver.SecretResolver);
      const sendSemaphore = yield* Semaphore.make(1);
      const connectTls = options?.connectTls ?? defaultTlsConnect;

      const resolvePasswordSecret = Effect.fnUntraced(function* (
        value: SettingsSecretValue,
      ): Effect.fn.Return<string, EmailGatewayError> {
        if (Option.isSome(secretResolverOpt)) {
          return yield* requireSettingsSecret(secretResolverOpt.value, value).pipe(
            Effect.mapError((cause) =>
              toEmailGatewayError("Failed to resolve email gateway password secret.", cause),
            ),
          );
        }
        return settingsSecretLiteral(value);
      });

      const withTlsSocket = <A>(
        target: { readonly host: string; readonly port: number },
        use: (socket: EmailSocketLike, reader: SocketProtocolReader) => Promise<A>,
      ): Effect.Effect<A, EmailGatewayError> =>
        Effect.scoped(
          Effect.gen(function* () {
            const conn = yield* Effect.acquireRelease(
              Effect.tryPromise({
                try: async () => {
                  const maybePromise = connectTls({
                    host: target.host,
                    port: target.port,
                    servername: target.host,
                  });
                  const socket =
                    maybePromise instanceof Promise ? await maybePromise : maybePromise;
                  const reader = new SocketProtocolReader(socket);
                  return { socket, reader };
                },
                catch: (cause) =>
                  toEmailGatewayError(
                    `Failed to connect via TLS to ${target.host}:${target.port}.`,
                    cause,
                  ),
              }),
              ({ socket, reader }) =>
                Effect.sync(() => {
                  reader.dispose();
                  try {
                    socket.destroy();
                  } catch {
                    // Ignore teardown errors on already-closed sockets.
                  }
                }),
            );
            const result = yield* Effect.tryPromise({
              try: () => use(conn.socket, conn.reader),
              catch: (cause) => toEmailGatewayError("Email TLS session failed.", cause),
            }).pipe(Effect.timeoutOption(Duration.millis(SOCKET_TIMEOUT_MS)));
            if (Option.isNone(result)) {
              return yield* new EmailGatewayError({ message: "Email TLS session timed out." });
            }
            return result.value;
          }),
        );

      const decodeRowToDraft = (
        row: EmailDraftDbRow,
      ): Effect.Effect<EmailDraftReply, EmailGatewayError> =>
        decodeEmailDraftReply({
          id: row.id,
          uid: row.uid,
          fromAddress: row.from_address,
          subject: row.subject,
          originalSnippet: row.original_snippet,
          draftBody: row.draft_body,
          status: Option.getOrElse(decodeEmailDraftStatus(row.status), () => "pending" as const),
          createdAt: row.created_at,
          sentAt: row.sent_at,
        }).pipe(
          Effect.mapError((cause) =>
            toEmailGatewayError(`Failed to decode email draft "${row.id}".`, cause),
          ),
        );

      const getDraftById = Effect.fnUntraced(function* (
        draftId: string,
      ): Effect.fn.Return<EmailDraftReply | null, EmailGatewayError> {
        const raw = yield* sql`
          SELECT
            id,
            uid,
            from_address,
            subject,
            original_snippet,
            draft_body,
            status,
            created_at,
            sent_at
          FROM email_draft_replies
          WHERE id = ${draftId}
          LIMIT 1
        `.pipe(
          Effect.mapError((cause) =>
            toEmailGatewayError(`Failed to load email draft "${draftId}".`, cause),
          ),
        );
        const rows = yield* decodeEmailDraftRows(raw).pipe(
          Effect.mapError((cause) =>
            toEmailGatewayError(`Failed to decode email draft "${draftId}".`, cause),
          ),
        );
        const row = rows[0];
        return row ? yield* decodeRowToDraft(row) : null;
      });

      const fetchDigest: EmailGatewayService["Service"]["fetchDigest"] = Effect.fn(
        "EmailGatewayService.fetchDigest",
      )(function* (input) {
        const settings = yield* serverSettings.getSettings.pipe(
          Effect.mapError((cause) => toEmailGatewayError("Failed to read server settings.", cause)),
        );
        const gw = settings.emailGateway ?? DEFAULT_EMAIL_GATEWAY;
        const now = yield* DateTime.now;
        const fetchedAt = DateTime.formatIso(DateTime.toUtc(now));

        // Zero network/TLS I/O while the email gateway is disabled.
        if (gw.enabled !== true) {
          return {
            items: [],
            fetchedAt,
            enabled: false,
            framedDigest: "",
          };
        }

        const imapHost = sanitizeEmailHeaderValue(gw.imapHost);
        const username = sanitizeEmailHeaderValue(gw.username);
        if (imapHost.length === 0 || username.length === 0) {
          return yield* new EmailGatewayError({
            message: "IMAP host and username are required when email gateway is enabled.",
          });
        }
        const password = yield* resolvePasswordSecret(gw.password);
        if (password.length === 0) {
          return yield* new EmailGatewayError({
            message: "Email gateway password is not configured.",
          });
        }

        const mailbox =
          sanitizeEmailHeaderValue(input?.mailbox ?? gw.mailbox ?? "INBOX") || "INBOX";
        const limit = Math.min(Math.max(input?.limit ?? gw.maxDigestEmails ?? 15, 1), 50);
        const unreadOnly = input?.unreadOnly ?? true;

        const items = yield* withTlsSocket(
          { host: imapHost, port: gw.imapPort },
          async (socket, reader) => {
            const greeting = await reader.readLine();
            if (!greeting.startsWith("* OK") && !greeting.startsWith("* PREAUTH")) {
              throw new EmailGatewayError({ message: "Unexpected IMAP server greeting." });
            }

            socket.write(
              `A001 LOGIN ${escapeImapQuotedString(username)} ${escapeImapQuotedString(password)}\r\n`,
            );
            const loginRes = await readImapUntaggedCommandResponse(reader, "A001");
            if (loginRes.status !== "OK") {
              throw new EmailGatewayError({ message: "IMAP authentication failed." });
            }

            socket.write(`A002 EXAMINE ${escapeImapQuotedString(mailbox)}\r\n`);
            const examineRes = await readImapUntaggedCommandResponse(reader, "A002");
            if (examineRes.status !== "OK") {
              throw new EmailGatewayError({
                message: `IMAP failed to open mailbox "${mailbox}" in read-only mode.`,
              });
            }

            socket.write(`A003 UID SEARCH ${unreadOnly ? "UNSEEN" : "ALL"}\r\n`);
            const searchRes = await readImapUntaggedCommandResponse(reader, "A003");
            if (searchRes.status !== "OK") {
              throw new EmailGatewayError({ message: "IMAP search failed." });
            }

            const uids: Array<string> = [];
            for (const line of searchRes.lines) {
              const searchMatch = /^\*\s+SEARCH(?:\s+(.*))?$/i.exec(line);
              if (!searchMatch || !searchMatch[1]) continue;
              for (const token of searchMatch[1].trim().split(/\s+/)) {
                if (/^\d+$/.test(token)) {
                  uids.push(token);
                }
              }
            }

            const selectedUids = uids.slice(-limit).toReversed();
            if (selectedUids.length === 0) {
              try {
                socket.write("A004 LOGOUT\r\n");
              } catch {
                // Ignore close-time write errors.
              }
              return [] as Array<EmailDigestItem>;
            }

            socket.write(
              `A004 UID FETCH ${selectedUids.join(",")} (UID BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE)] BODY.PEEK[TEXT]<0.${IMAP_SNIPPET_BYTES}>)\r\n`,
            );
            const fetchRes = await readImapUntaggedCommandResponse(reader, "A004");
            if (fetchRes.status !== "OK") {
              throw new EmailGatewayError({ message: "IMAP fetch digest failed." });
            }

            try {
              socket.write("A005 LOGOUT\r\n");
              await readImapUntaggedCommandResponse(reader, "A005");
            } catch {
              // Best-effort LOGOUT.
            }

            const parsedByUid = new Map<string, EmailDigestItem>();
            for (const fetch of fetchRes.fetches) {
              const item = extractDigestItemFromFetch(fetch);
              if (item !== null) {
                parsedByUid.set(item.uid, item);
              }
            }
            return selectedUids
              .map((uid) => parsedByUid.get(uid))
              .filter((item): item is EmailDigestItem => item !== undefined);
          },
        );

        const framedDigest =
          items.length === 0
            ? ""
            : frameUntrustedText(
                "email_digest",
                { count: items.length },
                items
                  .map((item) =>
                    frameUntrustedText(
                      "email_message",
                      {
                        uid: item.uid,
                        from: item.from,
                        subject: item.subject,
                        date: item.date,
                      },
                      item.snippet,
                    ),
                  )
                  .join("\n\n"),
              );

        return {
          items,
          fetchedAt,
          enabled: true,
          framedDigest,
        };
      });

      const listDrafts: EmailGatewayService["Service"]["listDrafts"] = Effect.fn(
        "EmailGatewayService.listDrafts",
      )(function* (input) {
        const limit = Math.min(Math.max(input?.limit ?? 50, 1), 200);
        const statusFilter = input?.status;
        const raw =
          statusFilter !== undefined && statusFilter !== "all"
            ? yield* sql`
                SELECT
                  id,
                  uid,
                  from_address,
                  subject,
                  original_snippet,
                  draft_body,
                  status,
                  created_at,
                  sent_at
                FROM email_draft_replies
                WHERE status = ${statusFilter}
                ORDER BY created_at DESC
                LIMIT ${limit}
              `.pipe(
                Effect.mapError((cause) =>
                  toEmailGatewayError("Failed to list email drafts.", cause),
                ),
              )
            : yield* sql`
                SELECT
                  id,
                  uid,
                  from_address,
                  subject,
                  original_snippet,
                  draft_body,
                  status,
                  created_at,
                  sent_at
                FROM email_draft_replies
                ORDER BY created_at DESC
                LIMIT ${limit}
              `.pipe(
                Effect.mapError((cause) =>
                  toEmailGatewayError("Failed to list email drafts.", cause),
                ),
              );

        const rows = yield* decodeEmailDraftRows(raw).pipe(
          Effect.mapError((cause) => toEmailGatewayError("Failed to decode email drafts.", cause)),
        );
        const drafts: Array<EmailDraftReply> = [];
        for (const row of rows) {
          drafts.push(yield* decodeRowToDraft(row));
        }
        return { drafts };
      });

      const createDraft: EmailGatewayService["Service"]["createDraft"] = Effect.fn(
        "EmailGatewayService.createDraft",
      )(function* (input) {
        const uuid = yield* secureRandom.uuidV4();
        const id = `emdraft-${uuid}`;
        const now = yield* DateTime.now;
        const createdAt = DateTime.formatIso(DateTime.toUtc(now));
        const draft = yield* decodeEmailDraftReply({
          id,
          uid: input.uid.trim().slice(0, 120),
          fromAddress: input.fromAddress.trim().slice(0, 320),
          subject: input.subject.slice(0, 500),
          originalSnippet: input.originalSnippet.slice(0, 2000),
          draftBody: input.draftBody.slice(0, 20_000),
          status: "pending",
          createdAt,
          sentAt: null,
        }).pipe(
          Effect.mapError((cause) => toEmailGatewayError("Invalid email draft payload.", cause)),
        );

        yield* sql`
          INSERT INTO email_draft_replies (
            id,
            uid,
            from_address,
            subject,
            original_snippet,
            draft_body,
            status,
            created_at,
            sent_at
          ) VALUES (
            ${draft.id},
            ${draft.uid},
            ${draft.fromAddress},
            ${draft.subject},
            ${draft.originalSnippet},
            ${draft.draftBody},
            ${draft.status},
            ${draft.createdAt},
            ${draft.sentAt}
          )
        `.pipe(
          Effect.mapError((cause) => toEmailGatewayError("Failed to persist email draft.", cause)),
        );

        const framedOriginalSnippet = frameUntrustedText(
          "email_snippet",
          {
            uid: draft.uid,
            from: stripUntrustedControlChars(draft.fromAddress),
            subject: stripUntrustedControlChars(draft.subject),
          },
          scrubSensitiveContent(stripUntrustedControlChars(draft.originalSnippet), {
            strict: true,
          }).scrubbedText,
        );

        return { draft, framedOriginalSnippet };
      });

      const approveAndSendDraft: EmailGatewayService["Service"]["approveAndSendDraft"] = Effect.fn(
        "EmailGatewayService.approveAndSendDraft",
      )(function* (input) {
        return yield* sendSemaphore.withPermits(1)(
          Effect.gen(function* () {
            const draft = yield* getDraftById(input.draftId);
            if (draft === null) {
              return yield* new EmailGatewayError({
                message: `Email draft "${input.draftId}" was not found.`,
              });
            }
            if (draft.status === "sent") {
              return yield* new EmailGatewayError({
                message: `Email draft "${input.draftId}" has already been sent.`,
              });
            }
            if (draft.status === "dismissed") {
              return yield* new EmailGatewayError({
                message: `Email draft "${input.draftId}" was dismissed and cannot be sent.`,
              });
            }

            const recipientEmail = extractAndValidateEmailAddress(draft.fromAddress);
            if (recipientEmail === null) {
              return yield* new EmailGatewayError({
                message:
                  "Recipient email address is invalid or contains unsafe control characters.",
              });
            }

            const settings = yield* serverSettings.getSettings.pipe(
              Effect.mapError((cause) =>
                toEmailGatewayError("Failed to read server settings.", cause),
              ),
            );
            const gw = settings.emailGateway ?? DEFAULT_EMAIL_GATEWAY;
            if (gw.enabled !== true) {
              return yield* new EmailGatewayError({
                message: "Email gateway is disabled.",
              });
            }

            const smtpHost = sanitizeEmailHeaderValue(gw.smtpHost);
            const username = sanitizeEmailHeaderValue(gw.username);
            if (smtpHost.length === 0 || !validateEmailAddress(username)) {
              return yield* new EmailGatewayError({
                message: "SMTP host and a valid sender username email are required.",
              });
            }
            const password = yield* resolvePasswordSecret(gw.password);
            if (password.length === 0) {
              return yield* new EmailGatewayError({
                message: "Email gateway password is not configured.",
              });
            }

            const rawSubject = input.editedSubject ?? draft.subject;
            const safeSubject = sanitizeEmailHeaderValue(rawSubject).slice(0, 500);
            const finalBody = (input.editedBody ?? draft.draftBody).slice(0, 20_000);
            const safeUid = sanitizeEmailHeaderValue(draft.uid);
            const safeFromHeader = sanitizeEmailHeaderValue(username);
            const safeToHeader = sanitizeEmailHeaderValue(recipientEmail);
            const now = yield* DateTime.now;
            const sentAtIso = DateTime.formatIso(DateTime.toUtc(now));
            const rfcDate = formatRfc2822UtcDate(DateTime.toUtc(now));
            const safeMessageId = sanitizeEmailHeaderValue(`<${draft.id}@orbis.local>`);

            const headers = [
              `From: ${safeFromHeader}`,
              `To: ${safeToHeader}`,
              `Subject: ${safeSubject}`,
              `Date: ${sanitizeEmailHeaderValue(rfcDate)}`,
              `Message-ID: ${safeMessageId}`,
              ...(safeUid.length > 0 ? [`In-Reply-To: <${safeUid}>`] : []),
              "MIME-Version: 1.0",
              "Content-Type: text/plain; charset=utf-8",
            ].join("\r\n");

            const dotStuffedBody = dotStuffSmtpBody(finalBody);
            const authToken = Buffer.from(`\0${username}\0${password}`, "utf8").toString("base64");

            yield* withTlsSocket({ host: smtpHost, port: gw.smtpPort }, async (socket, reader) => {
              const greeting = await readSmtpResponse(reader);
              if (greeting.code !== 220) {
                throw new EmailGatewayError({
                  message: `SMTP greeting failed with code ${greeting.code}.`,
                });
              }

              socket.write("EHLO orbis.local\r\n");
              const ehlo = await readSmtpResponse(reader);
              if (ehlo.code !== 250) {
                throw new EmailGatewayError({
                  message: `SMTP EHLO failed with code ${ehlo.code}.`,
                });
              }

              socket.write(`AUTH PLAIN ${authToken}\r\n`);
              const auth = await readSmtpResponse(reader);
              if (auth.code !== 235) {
                throw new EmailGatewayError({ message: "SMTP authentication failed." });
              }

              socket.write(`MAIL FROM:<${username}>\r\n`);
              const mailFrom = await readSmtpResponse(reader);
              if (mailFrom.code !== 250) {
                throw new EmailGatewayError({
                  message: `SMTP MAIL FROM failed with code ${mailFrom.code}.`,
                });
              }

              socket.write(`RCPT TO:<${recipientEmail}>\r\n`);
              const rcptTo = await readSmtpResponse(reader);
              if (rcptTo.code !== 250 && rcptTo.code !== 251) {
                throw new EmailGatewayError({
                  message: `SMTP RCPT TO failed with code ${rcptTo.code}.`,
                });
              }

              socket.write("DATA\r\n");
              const dataReady = await readSmtpResponse(reader);
              if (dataReady.code !== 354) {
                throw new EmailGatewayError({
                  message: `SMTP DATA failed with code ${dataReady.code}.`,
                });
              }

              socket.write(`${headers}\r\n\r\n${dotStuffedBody}\r\n.\r\n`);
              const accepted = await readSmtpResponse(reader);
              if (accepted.code !== 250) {
                throw new EmailGatewayError({
                  message: `SMTP message delivery failed with code ${accepted.code}.`,
                });
              }

              try {
                socket.write("QUIT\r\n");
                await readSmtpResponse(reader);
              } catch {
                // Best-effort QUIT after accepted DATA.
              }
            });

            yield* sql`
              UPDATE email_draft_replies
              SET status = 'sent',
                  subject = ${safeSubject},
                  draft_body = ${finalBody},
                  sent_at = ${sentAtIso}
              WHERE id = ${draft.id}
            `.pipe(
              Effect.mapError((cause) =>
                toEmailGatewayError(`Failed to update sent status for draft "${draft.id}".`, cause),
              ),
            );

            const updatedDraft: EmailDraftReply = {
              ...draft,
              subject: safeSubject,
              draftBody: finalBody,
              status: "sent",
              sentAt: sentAtIso,
            };

            return {
              draft: updatedDraft,
              sent: true,
            };
          }),
        );
      });

      const dismissDraft: EmailGatewayService["Service"]["dismissDraft"] = Effect.fn(
        "EmailGatewayService.dismissDraft",
      )(function* (input) {
        return yield* sendSemaphore.withPermits(1)(
          Effect.gen(function* () {
            const draft = yield* getDraftById(input.draftId);
            if (draft === null) {
              return yield* new EmailGatewayError({
                message: `Email draft "${input.draftId}" was not found.`,
              });
            }
            if (draft.status === "sent") {
              return yield* new EmailGatewayError({
                message: `Email draft "${input.draftId}" has already been sent and cannot be dismissed.`,
              });
            }
            if (draft.status === "dismissed") {
              const framedOriginalSnippet = frameUntrustedText(
                "email_snippet",
                {
                  uid: draft.uid,
                  from: stripUntrustedControlChars(draft.fromAddress),
                  subject: stripUntrustedControlChars(draft.subject),
                },
                scrubSensitiveContent(stripUntrustedControlChars(draft.originalSnippet), {
                  strict: true,
                }).scrubbedText,
              );

              return { draft, framedOriginalSnippet };
            }
            yield* sql`
              UPDATE email_draft_replies
              SET status = 'dismissed'
              WHERE id = ${draft.id}
            `.pipe(
              Effect.mapError((cause) =>
                toEmailGatewayError(`Failed to dismiss email draft "${draft.id}".`, cause),
              ),
            );
            return {
              draft: {
                ...draft,
                status: "dismissed" as const,
              },
            };
          }),
        );
      });

      return EmailGatewayService.of({
        fetchDigest,
        listDrafts,
        createDraft,
        approveAndSendDraft,
        dismissDraft,
      });
    }),
  );

export const layer = makeLayer();

export const makeLayerForTest = (options?: EmailGatewayServiceTestOptions) => makeLayer(options);
