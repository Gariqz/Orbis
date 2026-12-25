import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  DEFAULT_MESSAGING_GATEWAYS,
  DEFAULT_PRIVACY_FIREWALL,
  DEFAULT_WHATSAPP_AUTO_REPLY,
  type MessagingGatewaysConfig,
  type PrivacyFirewallConfig,
  type WhatsAppAutoReplyConfig,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as PrivacyFirewallService from "../privacy/PrivacyFirewallService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as TtsService from "../speech/TtsService.ts";
import * as ChannelGatewayService from "./ChannelGatewayService.ts";
import * as WhatsAppAutoReplyService from "./WhatsAppAutoReplyService.ts";

interface SentReplyRecord {
  readonly jid: string;
  readonly text: string;
  readonly asVoice: boolean;
}

class MockBaileysSocket implements ChannelGatewayService.BaileysSocketLike {
  user: { id: string; lid?: string; name: string } = {
    id: "628111000000:1@s.whatsapp.net",
    name: "Orbis Owner",
  };
  readonly sentMessages: Array<{
    readonly jid: string;
    readonly text: string;
    readonly id: string;
  }> = [];
  readonly sentMedia: Array<{
    readonly jid: string;
    readonly content: ChannelGatewayService.BaileysOutboundContent;
    readonly id: string;
  }> = [];
  private nextId = 1;
  private readonly listeners = new Map<string, Array<(...args: ReadonlyArray<unknown>) => void>>();

  ev = {
    on: (event: string, listener: (...args: ReadonlyArray<unknown>) => void) => {
      const list = this.listeners.get(event) ?? [];
      list.push(listener);
      this.listeners.set(event, list);
    },
  } as ChannelGatewayService.BaileysSocketLike["ev"];

  emit(event: string, payload: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) {
      listener(payload);
    }
  }

  async sendMessage(jid: string, content: ChannelGatewayService.BaileysOutboundContent) {
    const id = `wa-orbis-${this.nextId++}`;
    if ("text" in content) {
      this.sentMessages.push({ jid, text: content.text, id });
    } else {
      this.sentMedia.push({ jid, content, id });
    }
    return { key: { id } };
  }

  async presenceSubscribe(): Promise<void> {}
  async sendPresenceUpdate(): Promise<void> {}
  async logout(): Promise<void> {}
  end(): void {}
}

function buildAutoReplyTestLayer(options: {
  readonly autoReplyOverrides?: Partial<WhatsAppAutoReplyConfig>;
  readonly privacyFirewallOverrides?: Partial<PrivacyFirewallConfig>;
  readonly debounceMsOverride?: number;
  readonly transport?: WhatsAppAutoReplyService.WhatsAppAutoReplyTransport;
  readonly onTextGeneration?: (prompt: string) => Effect.Effect<string>;
}) {
  const autoReply: WhatsAppAutoReplyConfig = {
    ...DEFAULT_WHATSAPP_AUTO_REPLY,
    enabled: true,
    ...options.autoReplyOverrides,
  };
  const messagingGateways: MessagingGatewaysConfig = {
    ...DEFAULT_MESSAGING_GATEWAYS,
    enabled: true,
    whatsapp: {
      enabled: true,
      selfChatOnly: true,
      allowedPhoneNumbers: [],
      autoReply,
    },
  };
  const privacyFirewall: PrivacyFirewallConfig = {
    ...DEFAULT_PRIVACY_FIREWALL,
    ...options.privacyFirewallOverrides,
  };

  const baseLayer = Layer.mergeAll(
    SqlitePersistence.layerMemory,
    ServerSettings.ServerSettingsService.layerTest({
      messagingGateways,
      privacyFirewall,
    }),
    NodeServices.layer,
    NodeCrypto.layer,
  );

  const mockTextGen: TextGeneration.TextGeneration["Service"] = {
    generateCommitMessage: () => Effect.die("unused"),
    generatePrContent: () => Effect.die("unused"),
    generateBranchName: () => Effect.die("unused"),
    generateThreadTitle: () => Effect.die("unused"),
    generateReviewGuide: () => Effect.die("unused"),
    generateTranscriptionPostProcessing: (input) =>
      options.onTextGeneration !== undefined
        ? options
            .onTextGeneration(input.prompt)
            .pipe(Effect.map((transcription) => ({ transcription })))
        : Effect.succeed({ transcription: "AI generated WhatsApp reply" }),
  };

  const privacyLayer = PrivacyFirewallService.makeLayerForTest().pipe(
    Layer.provideMerge(baseLayer),
  );

  return WhatsAppAutoReplyService.makeLayerForTest({
    debounceMsOverride: options.debounceMsOverride ?? 0,
    transport: options.transport,
    textGeneration: mockTextGen,
  }).pipe(
    Layer.provideMerge(privacyLayer),
    Layer.provideMerge(Layer.succeed(TextGeneration.TextGeneration, mockTextGen)),
  );
}

describe("WhatsAppAutoReplyService", () => {
  it.effect("hard-blocks neverReadContacts with 0 DB rows, 0 LLM calls, and 0 outbound sends", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-25T02:00:00.000Z"));
      const sentReplies: Array<SentReplyRecord> = [];
      let llmCalls = 0;

      const layer = buildAutoReplyTestLayer({
        autoReplyOverrides: {
          defaultMode: "auto-reply",
          faqRules: [
            {
              id: "faq-1",
              keywords: ["halo"],
              matchMode: "contains",
              replyText: "Halo juga!",
              enabled: true,
            },
          ],
        },
        privacyFirewallOverrides: {
          neverReadContacts: ["+6281234567890", "Mama", "Family Group"],
        },
        transport: {
          sendWhatsAppReply: (jid, text, opts) => {
            sentReplies.push({ jid, text, asVoice: opts?.asVoice === true });
            return Effect.succeed({ delivered: true });
          },
        },
        onTextGeneration: () => {
          llmCalls += 1;
          return Effect.succeed("Should never run");
        },
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* WhatsAppAutoReplyService.WhatsAppAutoReplyService;
          const sql = yield* SqlClient.SqlClient;

          // Match by phone/JID
          yield* service.handleIncomingMessage({
            jid: "6281234567890@s.whatsapp.net",
            phone: "+6281234567890",
            contactName: "Someone",
            text: "halo pin atm 1234",
          });
          // Match by contact display name
          yield* service.handleIncomingMessage({
            jid: "628999888777@s.whatsapp.net",
            contactName: "Mama",
            text: "jangan lupa makan",
          });
          // Match by group display name
          yield* service.handleIncomingMessage({
            jid: "120363000111@g.us",
            groupName: "Family Group",
            contactName: "Adik",
            isGroup: true,
            text: "halo semua",
          });

          yield* TestClock.adjust("50 millis");
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;

          expect(sentReplies).toHaveLength(0);
          expect(llmCalls).toBe(0);

          const inboxRows = yield* sql<{ count: number }>`
              SELECT COUNT(*) AS count FROM whatsapp_inbox_messages
            `;
          const draftRows = yield* sql<{ count: number }>`
              SELECT COUNT(*) AS count FROM whatsapp_draft_replies
            `;
          const contactRows = yield* sql<{ count: number }>`
              SELECT COUNT(*) AS count FROM whatsapp_contact_state
            `;
          const auditRows = yield* sql<{ count: number }>`
              SELECT COUNT(*) AS count FROM privacy_audit_log
            `;

          expect(inboxRows[0]?.count).toBe(0);
          expect(draftRows[0]?.count).toBe(0);
          expect(contactRows[0]?.count).toBe(0);
          expect(auditRows[0]?.count).toBe(0);
        }),
      ).pipe(Effect.provide(layer));
    }),
  );

  it.effect("coalesces 3 rapid bubbles from the same JID into 1 reply", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-25T03:00:00.000Z"));
      const sentQueue = yield* Queue.unbounded<SentReplyRecord>();
      const llmPrompts: Array<string> = [];

      const layer = buildAutoReplyTestLayer({
        debounceMsOverride: 50,
        autoReplyOverrides: {
          defaultMode: "auto-reply",
        },
        transport: {
          sendWhatsAppReply: (jid, text, opts) =>
            Queue.offer(sentQueue, { jid, text, asVoice: opts?.asVoice === true }).pipe(
              Effect.as({ delivered: true }),
            ),
        },
        onTextGeneration: (prompt) => {
          llmPrompts.push(prompt);
          return Effect.succeed("Got all three parts, thank you!");
        },
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* WhatsAppAutoReplyService.WhatsAppAutoReplyService;

          yield* service.handleIncomingMessage({
            jid: "628111222333@s.whatsapp.net",
            contactName: "Budi",
            text: "Halo",
          });
          yield* TestClock.adjust("20 millis");
          yield* service.handleIncomingMessage({
            jid: "628111222333@s.whatsapp.net",
            contactName: "Budi",
            text: "Mau tanya",
          });
          yield* TestClock.adjust("20 millis");
          yield* service.handleIncomingMessage({
            jid: "628111222333@s.whatsapp.net",
            contactName: "Budi",
            text: "Jadwal besok jam berapa?",
          });

          // Only after full 50ms idle since last bubble should flush occur.
          yield* TestClock.adjust("50 millis");
          const sent = yield* Queue.take(sentQueue);
          expect(sent.jid).toBe("628111222333@s.whatsapp.net");
          expect(sent.text).toBe("Got all three parts, thank you!");
          expect((yield* Queue.poll(sentQueue))._tag).toBe("None");

          expect(llmPrompts).toHaveLength(1);
          expect(llmPrompts[0]).toContain("Halo\nMau tanya\nJadwal besok jam berapa?");

          const inbox = yield* service.listInbox({});
          expect(inbox.messages).toHaveLength(2);
          const inbound = inbox.messages.find((m) => m.direction === "in");
          expect(inbound?.body).toBe("Halo\nMau tanya\nJadwal besok jam berapa?");
        }),
      ).pipe(Effect.provide(layer));
    }),
  );

  it.effect("matches 0-LLM FAQ fast rules without invoking TextGeneration", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-25T04:00:00.000Z"));
      const sentQueue = yield* Queue.unbounded<SentReplyRecord>();
      let llmCalls = 0;

      const layer = buildAutoReplyTestLayer({
        debounceMsOverride: 0,
        autoReplyOverrides: {
          defaultMode: "auto-reply",
          faqRules: [
            {
              id: "faq-hours",
              keywords: ["jam buka", "office hours"],
              matchMode: "contains",
              replyText: "Kami buka Senin-Jumat pukul 09:00-17:00 WIB.",
              enabled: true,
            },
          ],
        },
        transport: {
          sendWhatsAppReply: (jid, text, opts) =>
            Queue.offer(sentQueue, { jid, text, asVoice: opts?.asVoice === true }).pipe(
              Effect.as({ delivered: true }),
            ),
        },
        onTextGeneration: () => {
          llmCalls += 1;
          return Effect.succeed("LLM fallback");
        },
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* WhatsAppAutoReplyService.WhatsAppAutoReplyService;

          yield* service.handleIncomingMessage({
            jid: "628555111222@s.whatsapp.net",
            contactName: "Sari",
            text: "Kak, jam buka hari ini sampai kapan?",
          });

          const sent = yield* Queue.take(sentQueue);
          expect(sent.text).toBe("Kami buka Senin-Jumat pukul 09:00-17:00 WIB.");
          expect(llmCalls).toBe(0);
        }),
      ).pipe(Effect.provide(layer));
    }),
  );

  it.effect(
    "blocks auto-send on escalation keyword, creates escalated draft, pauses contact, and notifies owner",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-25T05:00:00.000Z"));
        const sentReplies: Array<SentReplyRecord> = [];
        const alertQueue = yield* Queue.unbounded<string>();
        let llmCalls = 0;

        const layer = buildAutoReplyTestLayer({
          debounceMsOverride: 0,
          autoReplyOverrides: {
            defaultMode: "auto-reply",
            escalationKeywords: ["otp", "refund", "transfer"],
          },
          transport: {
            sendWhatsAppReply: (jid, text, opts) => {
              sentReplies.push({ jid, text, asVoice: opts?.asVoice === true });
              return Effect.succeed({ delivered: true });
            },
            sendSelfChatNotification: (text) => Queue.offer(alertQueue, text).pipe(Effect.asVoid),
          },
          onTextGeneration: () => {
            llmCalls += 1;
            return Effect.succeed("Should not auto-reply");
          },
        });

        yield* Effect.scoped(
          Effect.gen(function* () {
            const service = yield* WhatsAppAutoReplyService.WhatsAppAutoReplyService;

            yield* service.handleIncomingMessage({
              jid: "628777888999@s.whatsapp.net",
              contactName: "Customer A",
              text: "Tolong proses refund saya sekarang",
            });

            const alertText = yield* Queue.take(alertQueue);
            expect(alertText).toContain("Customer A");
            expect(alertText).toContain("refund");
            expect(sentReplies).toHaveLength(0);
            expect(llmCalls).toBe(0);

            const drafts = yield* service.listDrafts({ status: "escalated" });
            expect(drafts.drafts).toHaveLength(1);
            expect(drafts.drafts[0]?.source).toBe("escalation");
            expect(drafts.drafts[0]?.status).toBe("escalated");
            expect(drafts.drafts[0]?.escalationReason).toContain("refund");

            const inbox = yield* service.listInbox({});
            expect(inbox.escalatedDraftCount).toBe(1);
            expect(inbox.contacts[0]?.manualPause).toBe(true);

            // Follow-up normal message from paused contact must also be suppressed.
            yield* service.handleIncomingMessage({
              jid: "628777888999@s.whatsapp.net",
              contactName: "Customer A",
              text: "Halo?",
            });
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;
            expect(sentReplies).toHaveLength(0);
            expect(llmCalls).toBe(0);
          }),
        ).pipe(Effect.provide(layer));
      }),
  );

  it.effect("enforces human takeover cooldown and resumes after cooldown expires", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-25T06:00:00.000Z"));
      const sentQueue = yield* Queue.unbounded<SentReplyRecord>();

      const layer = buildAutoReplyTestLayer({
        debounceMsOverride: 0,
        autoReplyOverrides: {
          defaultMode: "auto-reply",
          humanTakeoverCooldownMinutes: 15,
        },
        transport: {
          sendWhatsAppReply: (jid, text, opts) =>
            Queue.offer(sentQueue, { jid, text, asVoice: opts?.asVoice === true }).pipe(
              Effect.as({ delivered: true }),
            ),
        },
        onTextGeneration: () => Effect.succeed("Resumed reply"),
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* WhatsAppAutoReplyService.WhatsAppAutoReplyService;
          const jid = "628222333444@s.whatsapp.net";

          yield* service.recordHumanTakeover(jid, "Andi");

          const inbox = yield* service.listInbox({});
          expect(inbox.contacts).toHaveLength(1);
          expect(inbox.contacts[0]?.pausedUntil).not.toBeNull();

          yield* service.handleIncomingMessage({
            jid,
            contactName: "Andi",
            text: "Makasih infonya",
          });
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          expect((yield* Queue.poll(sentQueue))._tag).toBe("None");

          // Advance past 15-minute cooldown -> auto-reply resumes.
          yield* TestClock.adjust("16 minutes");
          yield* service.handleIncomingMessage({
            jid,
            contactName: "Andi",
            text: "Oh ya satu lagi",
          });

          const sent = yield* Queue.take(sentQueue);
          expect(sent.jid).toBe(jid);
          expect(sent.text).toBe("Resumed reply");
        }),
      ).pipe(Effect.provide(layer));
    }),
  );

  it.effect(
    "supports draft-approval workflow with approveDraft (editedText) and dismissDraft",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-25T07:00:00.000Z"));
        const sentReplies: Array<SentReplyRecord> = [];
        const draftNoticeQueue = yield* Queue.unbounded<string>();

        const layer = buildAutoReplyTestLayer({
          debounceMsOverride: 0,
          autoReplyOverrides: {
            defaultMode: "draft-approval",
            voiceNoteReplyMode: "mirror",
          },
          transport: {
            sendWhatsAppReply: (jid, text, opts) => {
              sentReplies.push({ jid, text, asVoice: opts?.asVoice === true });
              return Effect.succeed({ delivered: true });
            },
            sendSelfChatNotification: (text) =>
              Queue.offer(draftNoticeQueue, text).pipe(Effect.asVoid),
          },
          onTextGeneration: () => Effect.succeed("AI draft response"),
        });

        yield* Effect.scoped(
          Effect.gen(function* () {
            const service = yield* WhatsAppAutoReplyService.WhatsAppAutoReplyService;

            yield* service.handleIncomingMessage({
              jid: "628111000111@s.whatsapp.net",
              contactName: "Citra",
              text: "Voice note transcript: bisa meeting jam 3?",
              isVoiceNote: true,
              messageType: "audio",
            });
            yield* Queue.take(draftNoticeQueue);

            yield* service.handleIncomingMessage({
              jid: "628111000222@s.whatsapp.net",
              contactName: "Doni",
              text: "Promo masih ada?",
            });
            yield* Queue.take(draftNoticeQueue);

            const pending = yield* service.listDrafts({ status: "pending" });
            expect(pending.drafts).toHaveLength(2);
            const citraDraft = pending.drafts.find((d) => d.contactName === "Citra")!;
            const doniDraft = pending.drafts.find((d) => d.contactName === "Doni")!;
            expect(citraDraft.replyAsVoice).toBe(true);
            expect(doniDraft.replyAsVoice).toBe(false);
            expect(sentReplies).toHaveLength(0);

            const approved = yield* service.approveDraft({
              draftId: citraDraft.id,
              editedText: "Bisa, kita ketemu jam 3 ya!",
            });
            expect(approved.sent).toBe(true);
            expect(approved.draft.status).toBe("approved");
            expect(approved.draft.draftText).toBe("Bisa, kita ketemu jam 3 ya!");
            expect(sentReplies).toEqual([
              {
                jid: "628111000111@s.whatsapp.net",
                text: "Bisa, kita ketemu jam 3 ya!",
                asVoice: true,
              },
            ]);

            const dismissed = yield* service.dismissDraft({ draftId: doniDraft.id });
            expect(dismissed.draft.status).toBe("dismissed");
            expect(sentReplies).toHaveLength(1);

            const inbox = yield* service.listInbox({});
            expect(inbox.pendingDraftCount).toBe(0);
          }),
        ).pipe(Effect.provide(layer));
      }),
  );

  it.effect("enforces maxRepliesPerContactPerHour rate limit and globalPaused toggle", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-25T08:00:00.000Z"));
      const sentQueue = yield* Queue.unbounded<SentReplyRecord>();

      const layer = buildAutoReplyTestLayer({
        debounceMsOverride: 0,
        autoReplyOverrides: {
          defaultMode: "auto-reply",
          maxRepliesPerContactPerHour: 2,
        },
        transport: {
          sendWhatsAppReply: (jid, text, opts) =>
            Queue.offer(sentQueue, { jid, text, asVoice: opts?.asVoice === true }).pipe(
              Effect.as({ delivered: true }),
            ),
        },
        onTextGeneration: () => Effect.succeed("Reply OK"),
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* WhatsAppAutoReplyService.WhatsAppAutoReplyService;
          const jid = "628444555666@s.whatsapp.net";

          yield* service.handleIncomingMessage({ jid, contactName: "Eko", text: "Msg 1" });
          expect((yield* Queue.take(sentQueue)).text).toBe("Reply OK");

          yield* service.handleIncomingMessage({ jid, contactName: "Eko", text: "Msg 2" });
          expect((yield* Queue.take(sentQueue)).text).toBe("Reply OK");

          // 3rd message within the same hour must be rate-limited.
          yield* service.handleIncomingMessage({ jid, contactName: "Eko", text: "Msg 3" });
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          expect((yield* Queue.poll(sentQueue))._tag).toBe("None");

          // Advance past 1-hour window -> replies resume, unless globalPaused is enabled.
          yield* TestClock.adjust("61 minutes");
          const paused = yield* service.setGlobalPause({ paused: true });
          expect(paused.globalPaused).toBe(true);

          yield* service.handleIncomingMessage({ jid, contactName: "Eko", text: "Msg 4" });
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          expect((yield* Queue.poll(sentQueue))._tag).toBe("None");

          const resumed = yield* service.setGlobalPause({ paused: false });
          expect(resumed.globalPaused).toBe(false);

          yield* service.handleIncomingMessage({ jid, contactName: "Eko", text: "Msg 5" });
          expect((yield* Queue.take(sentQueue)).text).toBe("Reply OK");
        }),
      ).pipe(Effect.provide(layer));
    }),
  );

  it.effect(
    "integrates with ChannelGatewayService for external messages, voice fallback, and human takeover",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-25T09:00:00.000Z"));
        let mockSock!: MockBaileysSocket;
        let ttsShouldFail = false;

        const mockTtsLayer = Layer.mock(TtsService.TtsService)({
          synthesize: () =>
            ttsShouldFail
              ? Effect.fail(new TtsService.TtsError({ engine: "edge", reason: "tts_failed" }))
              : Effect.succeed({
                  bytes: new Uint8Array([0x4f, 0x67, 0x67, 0x53]),
                  mimeType: "audio/ogg; codecs=opus",
                  fileName: "reply.ogg",
                  isOpus: true,
                  engine: "edge" as const,
                  language: "id" as const,
                  voiceId: "id-ID-ArdiNeural",
                }),
        });

        const baseLayer = Layer.mergeAll(
          SqlitePersistence.layerMemory,
          ServerConfig.layerTest("/tmp", { prefix: "t3-wa-autoreply-gw-" }).pipe(
            Layer.provideMerge(NodeServices.layer),
          ),
          MilestoneHub.layer,
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make((request) =>
              Effect.succeed(
                HttpClientResponse.fromWeb(request, new Response("{}", { status: 200 })),
              ),
            ),
          ),
          ServerSettings.ServerSettingsService.layerTest({
            messagingGateways: {
              ...DEFAULT_MESSAGING_GATEWAYS,
              enabled: true,
              whatsapp: {
                enabled: false,
                selfChatOnly: true,
                allowedPhoneNumbers: [],
                autoReply: {
                  ...DEFAULT_WHATSAPP_AUTO_REPLY,
                  enabled: true,
                  defaultMode: "auto-reply",
                  voiceNoteReplyMode: "mirror",
                  faqRules: [
                    {
                      id: "faq-gw",
                      keywords: ["cek harga"],
                      matchMode: "contains",
                      replyText: "Paket mulai Rp 100rb.",
                      enabled: true,
                    },
                  ],
                },
              },
            },
          }),
          NodeServices.layer,
          NodeCrypto.layer,
        );

        const autoReplyLayer = WhatsAppAutoReplyService.makeLayerForTest({
          debounceMsOverride: 0,
        }).pipe(Layer.provideMerge(baseLayer));

        const gatewayDeps = Layer.mergeAll(autoReplyLayer, mockTtsLayer);

        const fullLayer = ChannelGatewayService.makeLayerForTest({
          whatsappDriverInstalled: true,
          speechTranscriber: () => Effect.succeed("cek harga paket dong"),
          whatsappLoader: async () => {
            mockSock = new MockBaileysSocket();
            return {
              makeWASocket: () => mockSock,
              useMultiFileAuthState: async () => ({ state: {}, saveCreds: async () => {} }),
              downloadMediaMessage: async () => new Uint8Array([1, 2, 3, 4]),
              DisconnectReason: { loggedOut: 401 },
            };
          },
        }).pipe(Layer.provideMerge(gatewayDeps));

        yield* Effect.scoped(
          Effect.gen(function* () {
            const gateway = yield* ChannelGatewayService.ChannelGatewayService;
            const autoReply = yield* WhatsAppAutoReplyService.WhatsAppAutoReplyService;

            yield* autoReply.bindTransport({
              sendWhatsAppReply: (jid, text, opts) => gateway.sendWhatsAppReply(jid, text, opts),
              sendTyping: (jid) => gateway.sendWhatsAppTyping(jid),
              sendSelfChatNotification: (text) => gateway.sendWhatsAppSelfNotification(text),
            });

            yield* gateway.startRuntime;
            yield* gateway.performAction({ channel: "whatsapp", action: "connect" });
            mockSock.emit("connection.update", { connection: "open" });
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;

            // 1. Voice note from external contact -> transcribed -> mirror TTS voice reply.
            mockSock.emit("messages.upsert", {
              type: "notify",
              messages: [
                {
                  key: {
                    id: "ext-voice-1",
                    remoteJid: "628888111222@s.whatsapp.net",
                    fromMe: false,
                  },
                  pushName: "Fajar",
                  message: {
                    audioMessage: {
                      url: "https://example.invalid/voice.ogg",
                      mimetype: "audio/ogg",
                    },
                  },
                },
              ],
            });

            yield* TestClock.adjust("50 millis");
            for (let i = 0; i < 6; i += 1) {
              yield* Effect.yieldNow;
            }
            expect(mockSock.sentMedia).toHaveLength(1);
            expect(mockSock.sentMedia[0]?.jid).toBe("628888111222@s.whatsapp.net");
            expect(mockSock.sentMedia[0]?.content).toMatchObject({
              mimetype: "audio/ogg; codecs=opus",
              ptt: true,
            });

            // 2. TTS failure falls back cleanly to text reply.
            ttsShouldFail = true;
            const fallbackResult = yield* gateway.sendWhatsAppReply(
              "628888111222@s.whatsapp.net",
              "Fallback text reply",
              { asVoice: true },
            );
            expect(fallbackResult.delivered).toBe(true);
            expect(mockSock.sentMessages).toHaveLength(1);
            expect(mockSock.sentMessages[0]?.text).toBe("Fallback text reply");

            // 3. Echo of Orbis-sent ID does NOT trigger human takeover.
            const orbisSentId = mockSock.sentMessages[0]!.id;
            mockSock.emit("messages.upsert", {
              type: "notify",
              messages: [
                {
                  key: {
                    id: orbisSentId,
                    remoteJid: "628888111222@s.whatsapp.net",
                    fromMe: true,
                  },
                  message: { conversation: "Fallback text reply" },
                },
              ],
            });
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;
            const beforeTakeover = (yield* autoReply.listInbox({})).contacts.find(
              (c) => c.jid === "628888111222@s.whatsapp.net",
            );
            expect(beforeTakeover?.pausedUntil).toBeNull();

            // 4. Manual fromMe message NOT in Orbis-sent Set triggers human takeover cooldown.
            mockSock.emit("messages.upsert", {
              type: "notify",
              messages: [
                {
                  key: {
                    id: "manual-human-msg-1",
                    remoteJid: "628888111222@s.whatsapp.net",
                    fromMe: true,
                  },
                  message: { conversation: "Sebentar ya saya cek dulu" },
                },
              ],
            });
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;
            const afterTakeover = (yield* autoReply.listInbox({})).contacts.find(
              (c) => c.jid === "628888111222@s.whatsapp.net",
            );
            expect(afterTakeover?.pausedUntil).not.toBeNull();
          }),
        ).pipe(Effect.provide(fullLayer));
      }),
  );
});
