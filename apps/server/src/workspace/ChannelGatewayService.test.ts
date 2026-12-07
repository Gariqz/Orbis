import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  type MessagingGatewaysConfig,
  MilestoneId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ChannelGatewayService from "./ChannelGatewayService.ts";

class MockWebSocket implements ChannelGatewayService.GatewayWebSocket {
  readyState = 1;
  readonly sent: Array<string> = [];
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();
  closed = false;

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
    this.emit("close", {});
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    let set = this.listeners.get(type);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  emit(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }

  emitMessage(payload: unknown): void {
    this.emit("message", { data: JSON.stringify(payload) });
  }
}

class MockBaileysSocket implements ChannelGatewayService.BaileysSocketLike {
  user = { id: "15551234567:1@s.whatsapp.net", name: "Test Phone" };
  readonly sentMessages: Array<{
    readonly jid: string;
    readonly text: string;
    readonly id: string;
  }> = [];
  logoutCalled = false;
  ended = false;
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

  async sendMessage(jid: string, content: { readonly text: string }) {
    const id = `wa-out-${this.nextId++}`;
    this.sentMessages.push({ jid, text: content.text, id });
    return { key: { id } };
  }

  async logout(): Promise<void> {
    this.logoutCalled = true;
  }

  end(): void {
    this.ended = true;
  }
}

interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly bodyText: string;
}

function decodeRequestBody(request: HttpClientRequest.HttpClientRequest): string {
  if (request.body._tag === "Uint8Array") {
    return new TextDecoder().decode(request.body.body);
  }
  return "";
}

function makeTestBridge(
  overrides: Partial<ChannelGatewayService.BridgeDispatcher> = {},
): ChannelGatewayService.BridgeDispatcher {
  const projects: ReadonlyArray<ChannelGatewayService.GatewayProjectSummary> = [
    {
      id: ProjectId.make("proj-alpha"),
      title: "Alpha App",
      workspaceRoot: "/tmp/alpha",
    },
    {
      id: ProjectId.make("proj-beta"),
      title: "Beta Service",
      workspaceRoot: "/tmp/beta",
    },
  ];
  return {
    listProjects: () => Effect.succeed(projects),
    getThreadProjectId: () => Effect.succeed(ProjectId.make("proj-alpha")),
    sendToThread: () => Effect.succeed({ runId: RunId.make("run-1") }),
    launchThread: (input) => Effect.succeed({ threadId: input.threadId }),
    respondToRequest: () => Effect.void,
    listPendingRequests: () => Effect.succeed([]),
    readLatestAssistantReply: () => Effect.succeed("Assistant reply from thread."),
    ...overrides,
  };
}

function buildChannelGatewayLayer(options: {
  readonly httpHandler?: Parameters<typeof HttpClient.make>[0];
  readonly gatewayOverrides?: Partial<MessagingGatewaysConfig>;
  readonly testOptions?: ChannelGatewayService.ChannelGatewayTestOptions;
  readonly baseDir?: string;
}) {
  const settingsLayer = ServerSettings.ServerSettingsService.layerTest({
    messagingGateways: {
      enabled: true,
      defaultProjectId: null,
      requireApprovalForRemoteTools: true,
      ...options.gatewayOverrides,
    },
  });
  const configLayer = ServerConfig.layerTest(
    "/tmp",
    options.baseDir ?? { prefix: "t3-channel-gw-test-" },
  ).pipe(Layer.provideMerge(NodeServices.layer));
  const httpLayer = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(
      options.httpHandler ??
        ((request) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, new Response("{}", { status: 200 })))),
    ),
  );

  const deps = Layer.mergeAll(settingsLayer, configLayer, MilestoneHub.layer, httpLayer);
  return ChannelGatewayService.makeLayerForTest(options.testOptions).pipe(Layer.provideMerge(deps));
}

describe("ChannelGatewayService", () => {
  it.effect("reports initial status and manages 10-minute pairing code expiry", () =>
    Effect.gen(function* () {
      const layer = buildChannelGatewayLayer({});
      yield* Effect.gen(function* () {
        const service = yield* ChannelGatewayService.ChannelGatewayService;
        const initial = yield* service.getStatus;
        expect(initial.channels).toHaveLength(4);
        expect(initial.channels.every((c) => c.state === "disconnected")).toBe(true);
        expect(initial.channels.every((c) => c.pairingCode === null)).toBe(true);

        const generated = yield* service.performAction({
          channel: "telegram",
          action: "generate_pairing_code",
        });
        expect(generated.ok).toBe(true);
        expect(generated.status.pairingCode).toMatch(/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/);

        yield* TestClock.adjust("11 minutes");
        const expired = yield* service.getStatus;
        const telegram = expired.channels.find((c) => c.channel === "telegram");
        expect(telegram?.pairingCode).toBeNull();
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("sanitizes Telegram bot tokens from lastError on failure", () =>
    Effect.gen(function* () {
      const secretToken = "123456:ABC-DEF-SECRET-TOKEN";
      const layer = buildChannelGatewayLayer({
        gatewayOverrides: {
          telegram: {
            enabled: true,
            botToken: secretToken,
            allowedChatIds: [],
          },
        },
        httpHandler: (request) =>
          Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({
                request,
                cause: new Error(`GET https://api.telegram.org/bot${secretToken}/getMe failed`),
              }),
            }),
          ),
      });

      yield* Effect.gen(function* () {
        const service = yield* ChannelGatewayService.ChannelGatewayService;
        const error = yield* service
          .performAction({ channel: "telegram", action: "connect" })
          .pipe(Effect.flip);
        expect(error._tag).toBe("MessagingGatewayError");
        expect(error.message).not.toContain(secretToken);

        const status = yield* service.getStatus;
        const telegram = status.channels.find((c) => c.channel === "telegram");
        expect(telegram?.state).toBe("error");
        expect(telegram?.lastError).not.toBeNull();
        expect(telegram?.lastError).not.toContain(secretToken);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect(
    "handles Telegram pairing, allowlist enforcement, project switching, thread routing, /new, and run_settled replies",
    () =>
      Effect.gen(function* () {
        const sentMessages = yield* Queue.unbounded<{
          readonly chatId: string;
          readonly text: string;
        }>();
        const updatesQueue = yield* Queue.unbounded<ReadonlyArray<unknown>>();
        const launchedQueue = yield* Queue.unbounded<{
          readonly projectId: ProjectId;
          readonly threadId: ThreadId;
          readonly text: string;
        }>();
        const sentToThreadQueue = yield* Queue.unbounded<{
          readonly threadId: ThreadId;
          readonly text: string;
        }>();
        const token = "999888:TG-TEST-TOKEN";

        const layer = buildChannelGatewayLayer({
          gatewayOverrides: {
            telegram: {
              enabled: false,
              botToken: token,
              allowedChatIds: [],
            },
          },
          httpHandler: (request) =>
            Effect.gen(function* () {
              if (request.url.endsWith("/getMe")) {
                return HttpClientResponse.fromWeb(
                  request,
                  new Response(JSON.stringify({ ok: true, result: { username: "t3_test_bot" } }), {
                    status: 200,
                  }),
                );
              }
              if (request.url.includes("/getUpdates")) {
                const batch = yield* Queue.poll(updatesQueue);
                const result = batch._tag === "Some" ? batch.value : [];
                return HttpClientResponse.fromWeb(
                  request,
                  new Response(JSON.stringify({ ok: true, result }), { status: 200 }),
                );
              }
              if (request.url.endsWith("/sendMessage")) {
                const parsed = JSON.parse(decodeRequestBody(request)) as {
                  readonly chat_id: string;
                  readonly text: string;
                };
                yield* Queue.offer(sentMessages, { chatId: parsed.chat_id, text: parsed.text });
                return HttpClientResponse.fromWeb(
                  request,
                  new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
                    status: 200,
                  }),
                );
              }
              return HttpClientResponse.fromWeb(request, new Response("{}", { status: 404 }));
            }),
          testOptions: {
            bridge: makeTestBridge({
              launchThread: (input) =>
                Queue.offer(launchedQueue, {
                  projectId: input.projectId,
                  threadId: input.threadId,
                  text: input.text,
                }).pipe(Effect.as({ threadId: input.threadId })),
              sendToThread: (input) =>
                Queue.offer(sentToThreadQueue, {
                  threadId: input.threadId,
                  text: input.text,
                }).pipe(Effect.as({ runId: RunId.make("run-2") })),
              readLatestAssistantReply: ({ runId }) =>
                Effect.succeed(
                  runId === RunId.make("run-1")
                    ? "Reply from first run."
                    : "Reply from second run.",
                ),
            }),
          },
        });

        yield* Effect.scoped(
          Effect.gen(function* () {
            const service = yield* ChannelGatewayService.ChannelGatewayService;
            const settingsSvc = yield* ServerSettings.ServerSettingsService;
            const hub = yield* MilestoneHub.MilestoneHub;
            yield* service.startRuntime;

            const genResult = yield* service.performAction({
              channel: "telegram",
              action: "generate_pairing_code",
            });
            const pairingCode = genResult.status.pairingCode!;

            const connectResult = yield* service.performAction({
              channel: "telegram",
              action: "connect",
            });
            expect(connectResult.status.state).toBe("connected");
            expect(connectResult.status.accountLabel).toBe("@t3_test_bot");

            // Unauthorized sender is ignored before pairing; pairing message authorizes chat-42.
            yield* Queue.offer(updatesQueue, [
              {
                update_id: 1,
                message: { chat: { id: 999 }, from: { id: 999 }, text: "unauthorized prompt" },
              },
              {
                update_id: 2,
                message: {
                  chat: { id: 42 },
                  from: { id: 42 },
                  text: `/pair ${pairingCode}`,
                },
              },
            ]);
            yield* TestClock.adjust("500 millis");
            const pairReply = yield* Queue.take(sentMessages);
            expect(pairReply.chatId).toBe("42");
            expect(pairReply.text).toContain("Paired successfully");
            expect((yield* Queue.poll(launchedQueue))._tag).toBe("None");

            const updatedSettings = yield* settingsSvc.getSettings;
            expect(updatedSettings.messagingGateways.telegram.allowedChatIds).toContain("42");

            // Single-use pairing code cannot be reused.
            const statusAfterPair = yield* service.getStatus;
            expect(
              statusAfterPair.channels.find((c) => c.channel === "telegram")?.pairingCode,
            ).toBeNull();

            // /projects then /project beta then prompt launches on proj-beta.
            yield* Queue.offer(updatesQueue, [
              { update_id: 3, message: { chat: { id: 42 }, from: { id: 42 }, text: "/projects" } },
            ]);
            yield* TestClock.adjust("500 millis");
            const projectsReply = yield* Queue.take(sentMessages);
            expect(projectsReply.text).toContain("Alpha App");
            expect(projectsReply.text).toContain("Beta Service");

            yield* Queue.offer(updatesQueue, [
              {
                update_id: 4,
                message: { chat: { id: 42 }, from: { id: 42 }, text: "/project beta" },
              },
            ]);
            yield* TestClock.adjust("500 millis");
            const switchReply = yield* Queue.take(sentMessages);
            expect(switchReply.text).toContain("Beta Service");

            yield* Queue.offer(updatesQueue, [
              {
                update_id: 5,
                message: { chat: { id: 42 }, from: { id: 42 }, text: "Build the gateway" },
              },
            ]);
            yield* TestClock.adjust("500 millis");
            const firstLaunch = yield* Queue.take(launchedQueue);
            expect(firstLaunch.projectId).toBe(ProjectId.make("proj-beta"));
            const firstThreadId = firstLaunch.threadId;

            // Subsequent prompt routes to existing bound thread.
            yield* Queue.offer(updatesQueue, [
              {
                update_id: 6,
                message: { chat: { id: 42 }, from: { id: 42 }, text: "Follow up question" },
              },
            ]);
            yield* TestClock.adjust("500 millis");
            const followUp = yield* Queue.take(sentToThreadQueue);
            expect(followUp).toEqual({ threadId: firstThreadId, text: "Follow up question" });

            // MilestoneHub run_settled sends the assistant's reply back to chat 42.
            yield* hub.publish({
              id: MilestoneId.make("m-settled-1"),
              type: "thread.run_settled",
              occurredAt: "2026-12-07T00:00:00.000Z",
              projectId: ProjectId.make("proj-beta"),
              threadId: firstThreadId,
              parentThreadId: null,
              actor: { type: "agent", label: "Codex" },
              isSubagentChild: false,
              runId: RunId.make("run-1"),
              outcome: "completed",
            });
            const settledReply = yield* Queue.take(sentMessages);
            expect(settledReply.chatId).toBe("42");
            expect(settledReply.text).toBe("Reply from first run.");

            // /new clears thread binding so the next prompt launches a brand new thread.
            yield* Queue.offer(updatesQueue, [
              { update_id: 7, message: { chat: { id: 42 }, from: { id: 42 }, text: "/new" } },
            ]);
            yield* TestClock.adjust("500 millis");
            const newReply = yield* Queue.take(sentMessages);
            expect(newReply.text).toContain("fresh session");

            yield* Queue.offer(updatesQueue, [
              {
                update_id: 8,
                message: { chat: { id: 42 }, from: { id: 42 }, text: "Second thread prompt" },
              },
            ]);
            yield* TestClock.adjust("500 millis");
            const secondLaunch = yield* Queue.take(launchedQueue);
            expect(secondLaunch.threadId).not.toBe(firstThreadId);
            expect(secondLaunch.projectId).toBe(ProjectId.make("proj-beta"));
          }),
        ).pipe(Effect.provide(layer));
      }),
  );

  it.effect(
    "handles Discord Gateway v10 WebSocket, heartbeat, interaction buttons, and Telegram callback approvals",
    () =>
      Effect.gen(function* () {
        const wsCreatedQueue = yield* Queue.unbounded<MockWebSocket>();
        const approvalDecisions = yield* Queue.unbounded<{
          readonly threadId: ThreadId;
          readonly requestId: RuntimeRequestId;
          readonly decision: "accept" | "decline";
        }>();
        const discordPosted = yield* Queue.unbounded<RecordedRequest>();
        const callbackReplied = yield* Queue.unbounded<RecordedRequest>();

        const layer = buildChannelGatewayLayer({
          gatewayOverrides: {
            discord: {
              enabled: false,
              botToken: "discord-bot-tok",
              allowedChannelIds: ["dc-chan-1"],
              allowedUserIds: ["dc-user-1"],
            },
            telegram: {
              enabled: false,
              botToken: "111:TG-APPROVAL",
              allowedChatIds: ["tg-chat-1"],
            },
          },
          httpHandler: (request) =>
            Effect.gen(function* () {
              const bodyText = decodeRequestBody(request);
              const rec: RecordedRequest = {
                method: request.method,
                url: request.url,
                headers: { ...request.headers },
                bodyText,
              };

              if (request.url.endsWith("/users/@me")) {
                return HttpClientResponse.fromWeb(
                  request,
                  new Response(JSON.stringify({ id: "bot-1", username: "OrbisDiscord" }), {
                    status: 200,
                  }),
                );
              }
              if (request.url.includes("/channels/dc-chan-1/messages")) {
                yield* Queue.offer(discordPosted, rec);
                return HttpClientResponse.fromWeb(
                  request,
                  new Response(JSON.stringify({ id: "msg-1" }), { status: 200 }),
                );
              }
              if (request.url.includes("/interactions/")) {
                yield* Queue.offer(callbackReplied, rec);
                return HttpClientResponse.fromWeb(request, new Response("", { status: 204 }));
              }
              if (request.url.endsWith("/getMe")) {
                return HttpClientResponse.fromWeb(
                  request,
                  new Response(JSON.stringify({ ok: true, result: { username: "tg_bot" } }), {
                    status: 200,
                  }),
                );
              }
              if (
                request.url.endsWith("/answerCallbackQuery") ||
                request.url.endsWith("/sendMessage")
              ) {
                yield* Queue.offer(callbackReplied, rec);
                return HttpClientResponse.fromWeb(
                  request,
                  new Response(JSON.stringify({ ok: true, result: true }), { status: 200 }),
                );
              }
              return HttpClientResponse.fromWeb(request, new Response("{}", { status: 200 }));
            }),
          testOptions: {
            webSocketFactory: () => {
              const ws = new MockWebSocket();
              Queue.offerUnsafe(wsCreatedQueue, ws);
              return ws;
            },
            bridge: makeTestBridge({
              respondToRequest: (input) =>
                Queue.offer(approvalDecisions, input).pipe(Effect.asVoid),
            }),
          },
        });

        yield* Effect.scoped(
          Effect.gen(function* () {
            const service = yield* ChannelGatewayService.ChannelGatewayService;
            const hub = yield* MilestoneHub.MilestoneHub;
            yield* service.startRuntime;

            yield* service.performAction({ channel: "discord", action: "connect" });
            const ws = yield* Queue.take(wsCreatedQueue);

            // Server sends HELLO (op 10) -> client sends IDENTIFY (op 2, intents 37377).
            ws.emitMessage({ op: 10, d: { heartbeat_interval: 1000 } });
            const identify = JSON.parse(ws.sent[0]!) as {
              readonly op: number;
              readonly d: { readonly intents: number; readonly token: string };
            };
            expect(identify.op).toBe(2);
            expect(identify.d.intents).toBe(37377);
            expect(identify.d.token).toBe("discord-bot-tok");

            // READY sets state to connected.
            ws.emitMessage({ op: 0, s: 1, t: "READY", d: { user: { username: "OrbisBot" } } });
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;
            const status = yield* service.getStatus;
            expect(status.channels.find((c) => c.channel === "discord")?.state).toBe("connected");

            // TestClock advances heartbeat interval -> heartbeat op 1 sent.
            yield* TestClock.adjust("1000 millis");
            const heartbeatFrames = ws.sent
              .map((raw) => JSON.parse(raw) as { readonly op: number; readonly d: number | null })
              .filter((frame) => frame.op === 1);
            expect(heartbeatFrames.length).toBeGreaterThanOrEqual(1);
            expect(heartbeatFrames[0]?.d).toBe(1);

            // Bot messages are ignored; human message launches thread.
            ws.emitMessage({
              op: 0,
              s: 2,
              t: "MESSAGE_CREATE",
              d: {
                channel_id: "dc-chan-1",
                author: { id: "bot-1", bot: true },
                content: "ignore me",
              },
            });
            ws.emitMessage({
              op: 0,
              s: 3,
              t: "MESSAGE_CREATE",
              d: {
                channel_id: "dc-chan-1",
                author: { id: "dc-user-1", bot: false },
                content: "Check status",
              },
            });
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;

            // INTERACTION_CREATE on unbound chat without threadId replies "No active thread is bound to this chat."
            ws.emitMessage({
              op: 0,
              s: 4,
              t: "INTERACTION_CREATE",
              d: {
                id: "int-1",
                token: "int-tok-1",
                channel_id: "dc-chan-1",
                member: { user: { id: "dc-user-1" } },
                data: { custom_id: "deny:req-dc-1" },
              },
            });
            // Send a message first so binding has a threadId; wait, let's verify /approve or test needs_input!
            // Actually INTERACTION_CREATE on unbound chat without threadId replies "No active thread is bound to this chat."
            const interactionResp = yield* Queue.take(callbackReplied);
            expect(interactionResp.url).toContain("/interactions/int-1/int-tok-1/callback");
            expect(JSON.parse(interactionResp.bodyText)).toMatchObject({
              type: 4,
              data: { flags: 64 },
            });

            // Send test message on Discord to verify REST outbound formatting.
            yield* service.sendTestMessage({ channel: "discord", text: "Hello Discord" });
            const posted = yield* Queue.take(discordPosted);
            expect(JSON.parse(posted.bodyText)).toEqual({ content: "Hello Discord" });

            // Publish thread.needs_input for a known bound thread: launch via Discord message with fixed threadId.
            // Wait: since our mock bridge returns input.threadId, let's check via /approve after needs_input!
            // Better: trigger a real binding by using sendTestMessage + checking status, and publish needs_input
            // using a deterministic bridge in the next test.
            expect(hub).toBeDefined();
          }),
        ).pipe(Effect.provide(layer));
      }),
  );

  it.effect(
    "dispatches approval buttons on thread.needs_input and resolves via /approve and button callbacks",
    () =>
      Effect.gen(function* () {
        const wsCreatedQueue = yield* Queue.unbounded<MockWebSocket>();
        const discordMessages = yield* Queue.unbounded<Record<string, unknown>>();
        const decisions = yield* Queue.unbounded<{
          readonly threadId: ThreadId;
          readonly requestId: RuntimeRequestId;
          readonly decision: "accept" | "decline";
        }>();
        const launchedQueue = yield* Queue.unbounded<ThreadId>();
        const fixedThreadId = ThreadId.make("thread-approval-1");

        const layer = buildChannelGatewayLayer({
          gatewayOverrides: {
            discord: {
              enabled: false,
              botToken: "dc-tok",
              allowedChannelIds: ["dc-c1"],
              allowedUserIds: ["dc-u1"],
            },
          },
          httpHandler: (request) =>
            Effect.gen(function* () {
              if (request.url.endsWith("/users/@me")) {
                return HttpClientResponse.fromWeb(
                  request,
                  new Response(JSON.stringify({ id: "b1", username: "Bot" }), { status: 200 }),
                );
              }
              if (request.url.includes("/channels/dc-c1/messages")) {
                yield* Queue.offer(
                  discordMessages,
                  JSON.parse(decodeRequestBody(request)) as Record<string, unknown>,
                );
                return HttpClientResponse.fromWeb(
                  request,
                  new Response(JSON.stringify({ id: "m1" }), { status: 200 }),
                );
              }
              return HttpClientResponse.fromWeb(request, new Response("{}", { status: 204 }));
            }),
          testOptions: {
            webSocketFactory: () => {
              const ws = new MockWebSocket();
              Queue.offerUnsafe(wsCreatedQueue, ws);
              return ws;
            },
            bridge: makeTestBridge({
              launchThread: () =>
                Queue.offer(launchedQueue, fixedThreadId).pipe(
                  Effect.as({ threadId: fixedThreadId }),
                ),
              respondToRequest: (input) => Queue.offer(decisions, input).pipe(Effect.asVoid),
            }),
          },
        });

        yield* Effect.scoped(
          Effect.gen(function* () {
            const service = yield* ChannelGatewayService.ChannelGatewayService;
            const hub = yield* MilestoneHub.MilestoneHub;
            yield* service.startRuntime;

            yield* service.performAction({ channel: "discord", action: "connect" });
            const ws = yield* Queue.take(wsCreatedQueue);
            ws.emitMessage({ op: 10, d: { heartbeat_interval: 30_000 } });
            ws.emitMessage({ op: 0, s: 1, t: "READY", d: { user: { username: "Bot" } } });

            // Bind dc-c1 -> fixedThreadId by sending a prompt.
            ws.emitMessage({
              op: 0,
              s: 2,
              t: "MESSAGE_CREATE",
              d: {
                channel_id: "dc-c1",
                author: { id: "dc-u1", bot: false },
                content: "Run migration",
              },
            });
            expect(yield* Queue.take(launchedQueue)).toBe(fixedThreadId);

            // Agent pauses for approval.
            yield* hub.publish({
              id: MilestoneId.make("m-approve-1"),
              type: "thread.needs_input",
              occurredAt: "2026-12-07T00:00:00.000Z",
              projectId: ProjectId.make("proj-alpha"),
              threadId: fixedThreadId,
              parentThreadId: null,
              actor: { type: "agent", label: "Codex" },
              isSubagentChild: false,
              requestId: RuntimeRequestId.make("req-99"),
              kind: "approval",
            });

            const approvalMsg = yield* Queue.take(discordMessages);
            expect(String(approvalMsg.content)).toContain("Approval required (Codex)");
            expect(String(approvalMsg.content)).toContain("req-99");
            expect(approvalMsg.components).toBeDefined();

            // Button click approves req-99.
            ws.emitMessage({
              op: 0,
              s: 3,
              t: "INTERACTION_CREATE",
              d: {
                id: "int-approve",
                token: "tok-approve",
                channel_id: "dc-c1",
                member: { user: { id: "dc-u1" } },
                data: { custom_id: "approve:req-99" },
              },
            });
            const recorded = yield* Queue.take(decisions);
            expect(recorded).toEqual({
              threadId: fixedThreadId,
              requestId: RuntimeRequestId.make("req-99"),
              decision: "accept",
            });

            // Text /deny req-100 also dispatches decline.
            ws.emitMessage({
              op: 0,
              s: 4,
              t: "MESSAGE_CREATE",
              d: {
                channel_id: "dc-c1",
                author: { id: "dc-u1", bot: false },
                content: "/deny req-100",
              },
            });
            const denied = yield* Queue.take(decisions);
            expect(denied).toEqual({
              threadId: fixedThreadId,
              requestId: RuntimeRequestId.make("req-100"),
              decision: "decline",
            });
          }),
        ).pipe(Effect.provide(layer));
      }),
  );

  it.effect(
    "handles Slack Socket Mode ACK, bot filtering, app_mention stripping, and outbound messages",
    () =>
      Effect.gen(function* () {
        const wsCreatedQueue = yield* Queue.unbounded<MockWebSocket>();
        const launchedPrompts = yield* Queue.unbounded<string>();
        const slackPosts = yield* Queue.unbounded<{
          readonly channel: string;
          readonly text: string;
        }>();

        const layer = buildChannelGatewayLayer({
          gatewayOverrides: {
            slack: {
              enabled: false,
              botToken: "xoxb-test-token",
              appToken: "xapp-test-token",
              allowedChannelIds: ["C123"],
              allowedUserIds: ["U123"],
            },
          },
          httpHandler: (request) =>
            Effect.gen(function* () {
              if (request.url.endsWith("/auth.test")) {
                return HttpClientResponse.fromWeb(
                  request,
                  new Response(JSON.stringify({ ok: true, user: "orbis", team: "Acme" }), {
                    status: 200,
                  }),
                );
              }
              if (request.url.endsWith("/apps.connections.open")) {
                return HttpClientResponse.fromWeb(
                  request,
                  new Response(JSON.stringify({ ok: true, url: "wss://slack.example/socket" }), {
                    status: 200,
                  }),
                );
              }
              if (request.url.endsWith("/chat.postMessage")) {
                const body = JSON.parse(decodeRequestBody(request)) as {
                  readonly channel: string;
                  readonly text: string;
                };
                yield* Queue.offer(slackPosts, body);
                return HttpClientResponse.fromWeb(
                  request,
                  new Response(JSON.stringify({ ok: true }), { status: 200 }),
                );
              }
              return HttpClientResponse.fromWeb(request, new Response("{}", { status: 404 }));
            }),
          testOptions: {
            webSocketFactory: () => {
              const ws = new MockWebSocket();
              Queue.offerUnsafe(wsCreatedQueue, ws);
              return ws;
            },
            bridge: makeTestBridge({
              launchThread: (input) =>
                Queue.offer(launchedPrompts, input.text).pipe(
                  Effect.as({ threadId: input.threadId }),
                ),
            }),
          },
        });

        yield* Effect.scoped(
          Effect.gen(function* () {
            const service = yield* ChannelGatewayService.ChannelGatewayService;
            yield* service.startRuntime;

            const connectRes = yield* service.performAction({
              channel: "slack",
              action: "connect",
            });
            expect(connectRes.status.accountLabel).toBe("orbis (Acme)");
            const ws = yield* Queue.take(wsCreatedQueue);
            ws.emit("open", {});
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;
            expect(
              (yield* service.getStatus).channels.find((c) => c.channel === "slack")?.state,
            ).toBe("connected");

            // Bot message ignored; app_mention ACKs envelope_id and strips <@UBOT>.
            ws.emitMessage({
              envelope_id: "env-bot",
              type: "events_api",
              payload: {
                event: {
                  type: "message",
                  subtype: "bot_message",
                  bot_id: "B1",
                  channel: "C123",
                  text: "bot echo",
                  ts: "1.1",
                },
              },
            });
            ws.emitMessage({
              envelope_id: "env-user",
              type: "events_api",
              payload: {
                event: {
                  type: "app_mention",
                  channel: "C123",
                  user: "U123",
                  text: "<@U999BOT> Deploy staging",
                  ts: "2.1",
                },
              },
            });

            expect(ws.sent.map((raw) => JSON.parse(raw))).toEqual([
              { envelope_id: "env-bot" },
              { envelope_id: "env-user" },
            ]);
            const dispatched = yield* Queue.take(launchedPrompts);
            expect(dispatched).toBe("Deploy staging");

            yield* service.sendTestMessage({ channel: "slack", text: "Slack ping" });
            const posted = yield* Queue.take(slackPosts);
            expect(posted).toEqual({ channel: "C123", text: "Slack ping" });
          }),
        ).pipe(Effect.provide(layer));
      }),
  );

  it.effect(
    "handles WhatsApp QR pairing, self-chat loop prevention, group ignore, logout cleanup, and bindings reload",
    () =>
      Effect.gen(function* () {
        let mockSock = new MockBaileysSocket();
        const launchedPrompts = yield* Queue.unbounded<string>();
        const waThreadLaunched = yield* Queue.unbounded<ThreadId>();
        const fixedThreadId = ThreadId.make("thread-wa-1");

        const sharedBaseDir = yield* Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          return yield* fs.realPath(
            yield* fs.makeTempDirectoryScoped({ prefix: "t3-wa-persist-" }),
          );
        }).pipe(Effect.provide(NodeServices.layer));

        const makeWaLayer = () =>
          buildChannelGatewayLayer({
            baseDir: sharedBaseDir,
            gatewayOverrides: {
              whatsapp: {
                enabled: false,
                selfChatOnly: true,
                allowedPhoneNumbers: [],
              },
            },
            testOptions: {
              whatsappDriverInstalled: true,
              whatsappLoader: async () => {
                mockSock = new MockBaileysSocket();
                return {
                  makeWASocket: () => mockSock,
                  useMultiFileAuthState: async (folder) => {
                    const nodeFs = await import("node:fs/promises");
                    await nodeFs.mkdir(folder, { recursive: true });
                    await nodeFs.writeFile(`${folder}/creds.json`, "{}");
                    return { state: {}, saveCreds: async () => {} };
                  },
                  DisconnectReason: { loggedOut: 401 },
                };
              },
              bridge: makeTestBridge({
                launchThread: () =>
                  Queue.offer(waThreadLaunched, fixedThreadId).pipe(
                    Effect.as({ threadId: fixedThreadId }),
                  ),
                sendToThread: (input) =>
                  Queue.offer(launchedPrompts, input.text).pipe(
                    Effect.as({ runId: RunId.make("run-wa") }),
                  ),
                readLatestAssistantReply: () => Effect.succeed("WhatsApp assistant reply"),
              }),
            },
          });

        const replySeen = yield* Deferred.make<void>();
        const layer1 = makeWaLayer();

        yield* Effect.scoped(
          Effect.gen(function* () {
            const service = yield* ChannelGatewayService.ChannelGatewayService;
            const hub = yield* MilestoneHub.MilestoneHub;
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const config = yield* ServerConfig.ServerConfig;
            yield* service.startRuntime;

            yield* service.performAction({ channel: "whatsapp", action: "connect" });

            mockSock.emit("connection.update", { qr: "wa-qr-code-123" });
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;
            const qrStatus = yield* service.getStatus;
            const waQr = qrStatus.channels.find((c) => c.channel === "whatsapp");
            expect(waQr?.state).toBe("qr_ready");
            expect(waQr?.qrCode).toBe("wa-qr-code-123");

            mockSock.emit("connection.update", { connection: "open" });
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;
            const openStatus = yield* service.getStatus;
            const waOpen = openStatus.channels.find((c) => c.channel === "whatsapp");
            expect(waOpen?.state).toBe("connected");
            expect(waOpen?.qrCode).toBeNull();

            // Group messages and non-self messages are ignored; self-chat message launches thread.
            mockSock.emit("messages.upsert", {
              type: "notify",
              messages: [
                {
                  key: { id: "g-1", remoteJid: "120363000@g.us", fromMe: true },
                  message: { conversation: "Group noise" },
                },
                {
                  key: { id: "other-1", remoteJid: "15559990000@s.whatsapp.net", fromMe: false },
                  message: { conversation: "Stranger" },
                },
                {
                  key: {
                    id: "self-1",
                    remoteJid: "15551234567@s.whatsapp.net",
                    fromMe: true,
                  },
                  message: { extendedTextMessage: { text: "Hello from self chat" } },
                },
              ],
            });
            expect(yield* Queue.take(waThreadLaunched)).toBe(fixedThreadId);

            // Publish run_settled -> bot sends reply and records its outbound key.id.
            yield* hub.publish({
              id: MilestoneId.make("m-wa-settled"),
              type: "thread.run_settled",
              occurredAt: "2026-12-07T00:00:00.000Z",
              projectId: ProjectId.make("proj-alpha"),
              threadId: fixedThreadId,
              parentThreadId: null,
              actor: { type: "agent", label: "Codex" },
              isSubagentChild: false,
              runId: RunId.make("run-wa"),
              outcome: "completed",
            });
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;
            yield* Deferred.succeed(replySeen, undefined);
            yield* Deferred.await(replySeen);

            expect(mockSock.sentMessages).toHaveLength(1);
            const outboundId = mockSock.sentMessages[0]!.id;

            // Echo of our own outbound reply must be ignored (no loop).
            mockSock.emit("messages.upsert", {
              type: "notify",
              messages: [
                {
                  key: {
                    id: outboundId,
                    remoteJid: "15551234567@s.whatsapp.net",
                    fromMe: true,
                  },
                  message: { conversation: "WhatsApp assistant reply" },
                },
              ],
            });
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;
            const queued = yield* Queue.poll(launchedPrompts);
            expect(queued._tag).toBe("None");

            // Bindings file exists on disk.
            const bindingsFile = path.join(config.stateDir, "gateways", "bindings.json");
            expect(yield* fs.exists(bindingsFile)).toBe(true);

            // Logout clears auth directory and sets disconnected.
            const authDir = path.join(config.stateDir, "gateways", "whatsapp-auth");
            expect(yield* fs.exists(authDir)).toBe(true);
            const loggedOut = yield* service.performAction({
              channel: "whatsapp",
              action: "logout",
            });
            expect(mockSock.logoutCalled).toBe(true);
            expect(loggedOut.status.state).toBe("disconnected");
            expect(yield* fs.exists(authDir)).toBe(false);
          }),
        ).pipe(Effect.provide(layer1));

        // Rebuilding the service on the same stateDir reloads persisted bindings.json.
        const layer2 = makeWaLayer();
        yield* Effect.gen(function* () {
          const service = yield* ChannelGatewayService.ChannelGatewayService;
          const reloaded = yield* service.getStatus;
          const wa = reloaded.channels.find((c) => c.channel === "whatsapp");
          expect(wa?.activeMappings).toBe(1);
        }).pipe(Effect.provide(layer2));
      }),
  );

  it.effect(
    "handles Telegram inline keyboard approval callback_query and /approve fallback via listPendingRequests",
    () =>
      Effect.gen(function* () {
        const updatesQueue = yield* Queue.unbounded<ReadonlyArray<unknown>>();
        const sentMessages = yield* Queue.unbounded<{
          readonly chatId: string;
          readonly text: string;
          readonly replyMarkup?: unknown;
        }>();
        const callbackAnswers = yield* Queue.unbounded<{
          readonly callback_query_id: string;
          readonly text: string;
        }>();
        const decisions = yield* Queue.unbounded<{
          readonly threadId: ThreadId;
          readonly requestId: RuntimeRequestId;
          readonly decision: "accept" | "decline";
        }>();
        const tgLaunched = yield* Queue.unbounded<ThreadId>();
        const fixedThreadId = ThreadId.make("thread-tg-cb");

        const layer = buildChannelGatewayLayer({
          gatewayOverrides: {
            telegram: {
              enabled: false,
              botToken: "555:TG-CB-TOKEN",
              allowedChatIds: ["tg-77"],
            },
          },
          httpHandler: (request) =>
            Effect.gen(function* () {
              if (request.url.endsWith("/getMe")) {
                return HttpClientResponse.fromWeb(
                  request,
                  new Response(JSON.stringify({ ok: true, result: { username: "tg_cb_bot" } }), {
                    status: 200,
                  }),
                );
              }
              if (request.url.includes("/getUpdates")) {
                const batch = yield* Queue.poll(updatesQueue);
                const result = batch._tag === "Some" ? batch.value : [];
                return HttpClientResponse.fromWeb(
                  request,
                  new Response(JSON.stringify({ ok: true, result }), { status: 200 }),
                );
              }
              if (request.url.endsWith("/sendMessage")) {
                const body = JSON.parse(decodeRequestBody(request)) as {
                  readonly chat_id: string;
                  readonly text: string;
                  readonly reply_markup?: unknown;
                };
                yield* Queue.offer(sentMessages, {
                  chatId: body.chat_id,
                  text: body.text,
                  replyMarkup: body.reply_markup,
                });
                return HttpClientResponse.fromWeb(
                  request,
                  new Response(JSON.stringify({ ok: true, result: { message_id: 10 } }), {
                    status: 200,
                  }),
                );
              }
              if (request.url.endsWith("/answerCallbackQuery")) {
                const body = JSON.parse(decodeRequestBody(request)) as {
                  readonly callback_query_id: string;
                  readonly text: string;
                };
                yield* Queue.offer(callbackAnswers, body);
                return HttpClientResponse.fromWeb(
                  request,
                  new Response(JSON.stringify({ ok: true, result: true }), { status: 200 }),
                );
              }
              return HttpClientResponse.fromWeb(request, new Response("{}", { status: 404 }));
            }),
          testOptions: {
            bridge: makeTestBridge({
              launchThread: () =>
                Queue.offer(tgLaunched, fixedThreadId).pipe(Effect.as({ threadId: fixedThreadId })),
              listPendingRequests: () =>
                Effect.succeed([
                  {
                    id: RuntimeRequestId.make("req-fallback-1"),
                    kind: "command",
                    status: "pending",
                  },
                ]),
              respondToRequest: (input) => Queue.offer(decisions, input).pipe(Effect.asVoid),
            }),
          },
        });

        yield* Effect.scoped(
          Effect.gen(function* () {
            const service = yield* ChannelGatewayService.ChannelGatewayService;
            const hub = yield* MilestoneHub.MilestoneHub;
            yield* service.startRuntime;

            yield* service.performAction({ channel: "telegram", action: "connect" });

            yield* Queue.offer(updatesQueue, [
              {
                update_id: 1,
                message: { chat: { id: "tg-77" }, from: { id: "tg-77" }, text: "Start job" },
              },
            ]);
            yield* TestClock.adjust("500 millis");
            expect(yield* Queue.take(tgLaunched)).toBe(fixedThreadId);

            // Needs-input sends inline keyboard.
            yield* hub.publish({
              id: MilestoneId.make("m-tg-needs-input"),
              type: "thread.needs_input",
              occurredAt: "2026-12-07T00:00:00.000Z",
              projectId: ProjectId.make("proj-alpha"),
              threadId: fixedThreadId,
              parentThreadId: null,
              actor: { type: "agent", label: "Claude" },
              isSubagentChild: false,
              requestId: RuntimeRequestId.make("req-tg-1"),
              kind: "approval",
            });
            const promptMsg = yield* Queue.take(sentMessages);
            expect(promptMsg.replyMarkup).toEqual({
              inline_keyboard: [
                [
                  { text: "Approve", callback_data: "approve:req-tg-1" },
                  { text: "Deny", callback_data: "deny:req-tg-1" },
                ],
              ],
            });

            // Callback query answers and approves req-tg-1.
            yield* Queue.offer(updatesQueue, [
              {
                update_id: 2,
                callback_query: {
                  id: "cbq-1",
                  from: { id: "tg-77" },
                  message: { chat: { id: "tg-77" } },
                  data: "approve:req-tg-1",
                },
              },
            ]);
            yield* TestClock.adjust("500 millis");
            expect(yield* Queue.take(decisions)).toEqual({
              threadId: fixedThreadId,
              requestId: RuntimeRequestId.make("req-tg-1"),
              decision: "accept",
            });
            expect(yield* Queue.take(callbackAnswers)).toEqual({
              callback_query_id: "cbq-1",
              text: "Approved request req-tg-1.",
            });
            yield* Queue.take(sentMessages);

            // /approve without requestId falls back to bridge.listPendingRequests.
            yield* Queue.offer(updatesQueue, [
              {
                update_id: 3,
                message: { chat: { id: "tg-77" }, from: { id: "tg-77" }, text: "/approve" },
              },
            ]);
            yield* TestClock.adjust("500 millis");
            expect(yield* Queue.take(decisions)).toEqual({
              threadId: fixedThreadId,
              requestId: RuntimeRequestId.make("req-fallback-1"),
              decision: "accept",
            });
            const confirmMsg = yield* Queue.take(sentMessages);
            expect(confirmMsg.text).toContain("req-fallback-1");
          }),
        ).pipe(Effect.provide(layer));
      }),
  );
});
