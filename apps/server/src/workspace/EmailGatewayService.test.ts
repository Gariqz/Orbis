import * as NodeEvents from "node:events";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { EmailGatewayConfig } from "@t3tools/contracts/settings";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as EmailGatewayService from "./EmailGatewayService.ts";

class MockTlsSocket extends NodeEvents.EventEmitter implements EmailGatewayService.EmailSocketLike {
  readonly written: Array<string> = [];
  destroyed = false;
  private readonly pendingServerChunks: Array<string> = [];
  private readonly onClientWrite: (chunk: string, emitServerData: (text: string) => void) => void;

  constructor(onClientWrite: (chunk: string, emitServerData: (text: string) => void) => void) {
    super();
    this.onClientWrite = onClientWrite;
    this.on("newListener", (event) => {
      if (event === "data" && this.pendingServerChunks.length > 0) {
        const queued = this.pendingServerChunks.splice(0, this.pendingServerChunks.length);
        queueMicrotask(() => {
          for (const text of queued) {
            if (!this.destroyed) {
              this.emit("data", Buffer.from(text, "utf8"));
            }
          }
        });
      }
    });
  }

  emitServerData(text: string) {
    if (this.listenerCount("data") === 0) {
      this.pendingServerChunks.push(text);
      return;
    }
    queueMicrotask(() => {
      if (!this.destroyed) {
        this.emit("data", Buffer.from(text, "utf8"));
      }
    });
  }

  write(data: string | Uint8Array): boolean {
    const str = typeof data === "string" ? data : Buffer.from(data).toString("utf8");
    this.written.push(str);
    this.onClientWrite(str, (reply) => this.emitServerData(reply));
    return true;
  }

  end(): void {
    this.emit("close");
  }

  destroy(): void {
    this.destroyed = true;
    this.emit("close");
  }

  setTimeout(_timeoutMs: number, _callback?: () => void): this {
    return this;
  }
}

function buildTestLayer(options: {
  readonly emailGateway?: Partial<EmailGatewayConfig>;
  readonly connectTls?: EmailGatewayService.EmailTlsConnector;
}) {
  const baseLayer = Layer.mergeAll(
    SqlitePersistence.layerMemory,
    ServerSettings.ServerSettingsService.layerTest({
      emailGateway: {
        enabled: false,
        imapHost: "imap.example.com",
        imapPort: 993,
        smtpHost: "smtp.example.com",
        smtpPort: 465,
        username: "orbis@example.com",
        password: "app-password-secret",
        mailbox: "INBOX",
        maxDigestEmails: 10,
        requireApprovalBeforeSend: true,
        ...options.emailGateway,
      },
    }),
    NodeServices.layer,
    NodeCrypto.layer,
  );
  return EmailGatewayService.makeLayerForTest(
    options.connectTls ? { connectTls: options.connectTls } : undefined,
  ).pipe(Layer.provideMerge(baseLayer));
}

describe("EmailGatewayService", () => {
  it.effect("performs zero network or TLS calls when emailGateway.enabled is false", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-25T05:00:00.000Z"));
      let connectCalls = 0;
      const layer = buildTestLayer({
        emailGateway: { enabled: false },
        connectTls: () => {
          connectCalls += 1;
          throw new Error("TLS connector must not be called when emailGateway is disabled.");
        },
      });

      const outcome = yield* Effect.gen(function* () {
        const svc = yield* EmailGatewayService.EmailGatewayService;
        const digest = yield* svc.fetchDigest();
        const created = yield* svc.createDraft({
          uid: "101",
          fromAddress: "alice@example.com",
          subject: "Re: Status",
          originalSnippet: "How is it going?",
          draftBody: "All good!",
        });
        const sendBlocked = yield* svc
          .approveAndSendDraft({ draftId: created.draft.id })
          .pipe(Effect.flip);
        return { digest, sendBlocked };
      }).pipe(Effect.provide(layer));

      expect(connectCalls).toBe(0);
      expect(outcome.digest.enabled).toBe(false);
      expect(outcome.digest.items).toEqual([]);
      expect(outcome.sendBlocked._tag).toBe("EmailGatewayError");
    }),
  );

  it.effect(
    "fetches unread IMAP digest using read-only EXAMINE and BODY.PEEK and destroys socket",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-25T06:00:00.000Z"));
        let lastSocket: MockTlsSocket | null = null;
        let connectedTarget: { host: string; port: number } | null = null;

        const layer = buildTestLayer({
          emailGateway: {
            enabled: true,
            imapHost: "imap.example.com",
            imapPort: 993,
            username: "orbis@example.com",
            password: "secret-imap-password",
            mailbox: "INBOX",
            maxDigestEmails: 2,
          },
          connectTls: (opts) => {
            connectedTarget = { host: opts.host, port: opts.port };
            const socket = new MockTlsSocket((chunk, reply) => {
              if (chunk.startsWith("A001 LOGIN")) {
                reply("A001 OK LOGIN completed\r\n");
              } else if (chunk.startsWith("A002 EXAMINE")) {
                reply("* 5 EXISTS\r\nA002 OK [READ-ONLY] EXAMINE completed\r\n");
              } else if (chunk.startsWith("A003 UID SEARCH UNSEEN")) {
                reply("* SEARCH 101 102 103\r\nA003 OK SEARCH completed\r\n");
              } else if (chunk.startsWith("A004 UID FETCH 103,102")) {
                const hdr102 = [
                  "From: Bob <bob@example.com>",
                  "Subject: Older unread",
                  "Date: Fri, 25 Dec 2026 05:10:00 +0000",
                  "",
                  "",
                ].join("\r\n");
                const txt102 = "Hello from Bob.";
                const hdr103 = [
                  "From: Alice <alice@example.com>",
                  "Subject: Release check",
                  "Date: Fri, 25 Dec 2026 05:55:00 +0000",
                  "",
                  "",
                ].join("\r\n");
                const txt103 = "Please review the Orbis release notes.";
                reply(
                  `* 1 FETCH (UID 102 BODY[HEADER.FIELDS (FROM SUBJECT DATE)] {${Buffer.byteLength(hdr102)}}\r\n${hdr102} BODY[TEXT]<0> {${Buffer.byteLength(txt102)}}\r\n${txt102})\r\n` +
                    `* 2 FETCH (UID 103 BODY[HEADER.FIELDS (FROM SUBJECT DATE)] {${Buffer.byteLength(hdr103)}}\r\n${hdr103} BODY[TEXT]<0> {${Buffer.byteLength(txt103)}}\r\n${txt103})\r\n` +
                    "A004 OK FETCH completed\r\n",
                );
              } else if (chunk.startsWith("A005 LOGOUT")) {
                reply("* BYE IMAP4rev1 Server logging out\r\nA005 OK LOGOUT completed\r\n");
              }
            });
            lastSocket = socket;
            socket.emitServerData("* OK Orbis Mock IMAP Ready\r\n");
            return socket;
          },
        });

        const digest = yield* Effect.gen(function* () {
          const svc = yield* EmailGatewayService.EmailGatewayService;
          return yield* svc.fetchDigest();
        }).pipe(Effect.provide(layer));

        expect(connectedTarget).toEqual({ host: "imap.example.com", port: 993 });
        expect(digest.enabled).toBe(true);
        expect(digest.items).toHaveLength(2);
        expect(digest.items[0]).toEqual({
          uid: "103",
          from: "Alice <alice@example.com>",
          subject: "Release check",
          date: "Fri, 25 Dec 2026 05:55:00 +0000",
          snippet: "Please review the Orbis release notes.",
        });
        expect(digest.items[1]?.uid).toBe("102");

        const transcript = lastSocket!.written.join("");
        expect(transcript).toContain('EXAMINE "INBOX"');
        expect(transcript).not.toContain("SELECT ");
        expect(transcript).toContain("BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE)]");
        expect(transcript).toContain("BODY.PEEK[TEXT]<0.400>");
        expect(transcript).toContain("LOGOUT");
        expect(lastSocket!.destroyed).toBe(true);
      }),
  );

  it.effect(
    "sends approved draft via SMTP with AUTH PLAIN, dot-stuffing, CRLF sanitization, and blocks double-send/dismissed/invalid addresses",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-25T07:00:00.000Z"));
        let smtpSocket: MockTlsSocket | null = null;
        let smtpCalls = 0;

        const layer = buildTestLayer({
          emailGateway: {
            enabled: true,
            smtpHost: "smtp.example.com",
            smtpPort: 465,
            username: "orbis@example.com",
            password: "smtp-secret-password",
          },
          connectTls: () => {
            smtpCalls += 1;
            let inData = false;
            const socket = new MockTlsSocket((chunk, reply) => {
              if (inData) {
                if (chunk.includes("\r\n.\r\n")) {
                  inData = false;
                  reply("250 2.0.0 Ok: queued as 12345\r\n");
                }
                return;
              }
              if (chunk.startsWith("EHLO")) {
                reply("250-smtp.example.com\r\n250 AUTH PLAIN\r\n");
              } else if (chunk.startsWith("AUTH PLAIN")) {
                reply("235 2.7.0 Authentication successful\r\n");
              } else if (chunk.startsWith("MAIL FROM:")) {
                reply("250 2.1.0 Ok\r\n");
              } else if (chunk.startsWith("RCPT TO:")) {
                reply("250 2.1.5 Ok\r\n");
              } else if (chunk.startsWith("DATA\r\n")) {
                inData = true;
                reply("354 End data with <CR><LF>.<CR><LF>\r\n");
              } else if (chunk.startsWith("QUIT")) {
                reply("221 2.0.0 Bye\r\n");
              }
            });
            smtpSocket = socket;
            socket.emitServerData("220 smtp.example.com ESMTP ready\r\n");
            return socket;
          },
        });

        const outcome = yield* Effect.gen(function* () {
          const svc = yield* EmailGatewayService.EmailGatewayService;

          const created = yield* svc.createDraft({
            uid: "200",
            fromAddress: "Alice <alice@example.com>",
            subject: "Re: Weekly Sync\r\nBcc: evil@attacker.com",
            originalSnippet: "Can you send an update?",
            draftBody: "Initial draft",
          });

          const sent = yield* svc.approveAndSendDraft({
            draftId: created.draft.id,
            editedBody: "Line one\n.leading dot line\nLine three",
          });

          // Double-send must be rejected without touching SMTP.
          const doubleSendError = yield* svc
            .approveAndSendDraft({ draftId: created.draft.id })
            .pipe(Effect.flip);

          // Dismissed draft must be rejected without touching SMTP.
          const toDismiss = yield* svc.createDraft({
            uid: "201",
            fromAddress: "bob@example.com",
            subject: "Dismiss me",
            originalSnippet: "Snippet",
            draftBody: "Body",
          });
          const dismissed = yield* svc.dismissDraft({ draftId: toDismiss.draft.id });
          const sendDismissedError = yield* svc
            .approveAndSendDraft({ draftId: toDismiss.draft.id })
            .pipe(Effect.flip);

          // Invalid recipient email must be rejected before any SMTP socket is opened.
          const invalidEmailDraft = yield* svc.createDraft({
            uid: "202",
            fromAddress: "not-a-valid-email",
            subject: "Bad recipient",
            originalSnippet: "Snippet",
            draftBody: "Body",
          });
          const invalidEmailError = yield* svc
            .approveAndSendDraft({ draftId: invalidEmailDraft.draft.id })
            .pipe(Effect.flip);

          const crlfEmailDraft = yield* svc.createDraft({
            uid: "203",
            fromAddress: "victim@example.com\r\nBcc: evil@attacker.com",
            subject: "Header injection attempt",
            originalSnippet: "Snippet",
            draftBody: "Body",
          });
          const crlfEmailError = yield* svc
            .approveAndSendDraft({ draftId: crlfEmailDraft.draft.id })
            .pipe(Effect.flip);

          const listedSent = yield* svc.listDrafts({ status: "sent" });

          return {
            sent,
            doubleSendError,
            dismissed,
            sendDismissedError,
            invalidEmailError,
            crlfEmailError,
            listedSent,
          };
        }).pipe(Effect.provide(layer));

        expect(smtpCalls).toBe(1);
        expect(outcome.sent.sent).toBe(true);
        expect(outcome.sent.draft.status).toBe("sent");
        expect(outcome.sent.draft.sentAt).toBe("2026-12-25T07:00:00.000Z");
        expect(outcome.sent.draft.subject).toBe("Re: Weekly Sync Bcc: evil@attacker.com");

        const transcript = smtpSocket!.written.join("");
        const expectedAuth = Buffer.from(
          "\0orbis@example.com\0smtp-secret-password",
          "utf8",
        ).toString("base64");
        expect(transcript).toContain(`AUTH PLAIN ${expectedAuth}\r\n`);
        expect(transcript).toContain("MAIL FROM:<orbis@example.com>\r\n");
        expect(transcript).toContain("RCPT TO:<alice@example.com>\r\n");
        expect(transcript).toContain("\r\nSubject: Re: Weekly Sync Bcc: evil@attacker.com\r\n");
        expect(transcript).not.toContain("\r\nBcc: evil@attacker.com");
        expect(transcript).toContain("Line one\r\n..leading dot line\r\nLine three\r\n.\r\n");
        expect(smtpSocket!.destroyed).toBe(true);

        expect(outcome.doubleSendError._tag).toBe("EmailGatewayError");
        expect(outcome.dismissed.draft.status).toBe("dismissed");
        expect(outcome.sendDismissedError._tag).toBe("EmailGatewayError");
        expect(outcome.invalidEmailError._tag).toBe("EmailGatewayError");
        expect(outcome.crlfEmailError._tag).toBe("EmailGatewayError");
        expect(outcome.listedSent.drafts).toHaveLength(1);
      }),
  );
});
