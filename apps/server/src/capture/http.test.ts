// @effect-diagnostics globalFetch:off -- real HTTP boundary test against NodeHttpServer.layerTest.
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSessionId,
  LifeCaptureId,
  type AuthEnvironmentScope,
  type LifeCaptureAddResult,
  type LifeCaptureEntry,
  type LifeCaptureRecapResult,
  type LifeCaptureUndoResult,
} from "@t3tools/contracts";
import { it } from "@effect/vitest";
import { expect, vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as NetAddress from "effect/net/NetAddress";
import { HttpRouter, HttpServer } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as LifeCaptureService from "../life/LifeCaptureService.ts";
import { MAX_AUDIO_DECODE_INPUT_BYTES } from "../speech/audioDecode.ts";
import * as SpeechService from "../speech/SpeechService.ts";
import * as CaptureHttp from "./http.ts";

function createTestWavBuffer(sampleCount = 1600, sampleRate = 16000): Uint8Array {
  const dataSize = sampleCount * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeAscii = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };
  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataSize, true);
  return new Uint8Array(buffer);
}

const sampleEntry: LifeCaptureEntry = {
  id: LifeCaptureId.make("lc_test123456"),
  kind: "expense",
  title: "Beli kopi 25rb",
  rawText: "Beli kopi 25rb",
  amount: 25_000,
  currency: "IDR",
  category: "food_drink",
  projectName: null,
  dueAt: null,
  obsidianPath: "Finance/Ledger/2026-12.md",
  confidence: 0.88,
  source: "http_text",
  scheduledTaskId: null,
  undoneAt: null,
  createdAt: "2026-12-23T02:00:00.000Z",
};

const sampleAddResult: LifeCaptureAddResult = {
  entry: sampleEntry,
  createdReminderId: null,
  summary: "[expense] Beli kopi 25rb | 25000 IDR | -> Finance/Ledger/2026-12.md | id:lc_test123456",
  needsConfirmation: false,
};

const sampleRecapResult: LifeCaptureRecapResult = {
  period: "today",
  dateFrom: "2026-12-22T17:00:00.000Z",
  dateTo: "2026-12-23T16:59:59.999Z",
  totalsByCurrency: [{ currency: "IDR", income: 0, expense: 25_000, net: -25_000, count: 1 }],
  topExpenseCategories: [{ category: "food_drink", currency: "IDR", total: 25_000, count: 1 }],
  upcomingSchedules: [],
  recentEntries: [sampleEntry],
  markdownSummary: "## Life Recap (today)",
};

const sampleUndoResult: LifeCaptureUndoResult = {
  ok: true,
  undoneId: sampleEntry.id,
  message: "Undid [expense] Beli kopi 25rb.",
};

function makeAuthLayer(
  resolveScopes: (authHeader: string | undefined) => ReadonlyArray<AuthEnvironmentScope> | null,
) {
  return Layer.mock(EnvironmentAuth.EnvironmentAuth)({
    authenticateHttpRequest: (request) => {
      const scopes = resolveScopes(request.headers.authorization);
      if (scopes === null) {
        return Effect.fail(
          new EnvironmentAuth.ServerAuthInvalidCredentialError({
            diagnostic: "Invalid credential.",
          }),
        );
      }
      return Effect.succeed({
        sessionId: AuthSessionId.make("capture-test-session"),
        subject: "test-user",
        method: "bearer-access-token" as const,
        scopes,
      });
    },
  });
}

function makeTestServices(options?: {
  readonly captureImpl?: LifeCaptureService.LifeCaptureService["Service"]["capture"];
  readonly recapImpl?: LifeCaptureService.LifeCaptureService["Service"]["recap"];
  readonly undoImpl?: LifeCaptureService.LifeCaptureService["Service"]["undo"];
  readonly transcribeImpl?: SpeechService.SpeechService["Service"]["transcribe"];
  readonly resolveScopes?: (
    authHeader: string | undefined,
  ) => ReadonlyArray<AuthEnvironmentScope> | null;
}) {
  const defaultResolve = (
    header: string | undefined,
  ): ReadonlyArray<AuthEnvironmentScope> | null => {
    if (header === "Bearer operate") {
      return [AuthOrchestrationOperateScope, AuthOrchestrationReadScope];
    }
    if (header === "Bearer read-only") {
      return [AuthOrchestrationReadScope];
    }
    return null;
  };

  const lifeLayer = Layer.mock(LifeCaptureService.LifeCaptureService)({
    capture: options?.captureImpl ?? (() => Effect.succeed(sampleAddResult)),
    recap: options?.recapImpl ?? (() => Effect.succeed(sampleRecapResult)),
    list: () => Effect.succeed({ entries: [sampleEntry] }),
    undo: options?.undoImpl ?? (() => Effect.succeed(sampleUndoResult)),
    move: () => Effect.die("unused"),
  });

  const speechLayer = Layer.mock(SpeechService.SpeechService)({
    transcribe: options?.transcribeImpl ?? (() => Effect.succeed("Beli kopi 25rb")),
  });

  return Layer.mergeAll(
    lifeLayer,
    speechLayer,
    makeAuthLayer(options?.resolveScopes ?? defaultResolve),
    NodeServices.layer,
  );
}

const withServer = Effect.fn("test.captureHttp.withServer")(function* (
  servicesLayer: ReturnType<typeof makeTestServices>,
  run: (baseUrl: string) => Promise<void>,
) {
  yield* Layer.build(
    HttpRouter.serve(CaptureHttp.layer, { disableLogger: true, disableListenLog: true }).pipe(
      Layer.provide(servicesLayer),
    ),
  );
  const server = yield* HttpServer.HttpServer;
  const address = server.address as NetAddress.InetAddress;
  const host = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
  yield* Effect.promise(() => run(`http://${host}:${address.port}`));
});

it.live("enforces authentication and scopes on all /api/capture/* endpoints", () =>
  withServer(makeTestServices(), async (baseUrl) => {
    expect((await fetch(`${baseUrl}/api/capture/text`, { method: "POST" })).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/capture/voice`, { method: "POST" })).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/capture/undo`, { method: "POST" })).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/capture/recap`)).status).toBe(401);

    const readOnlyHeaders = {
      authorization: "Bearer read-only",
      "content-type": "application/json",
    };
    expect(
      (
        await fetch(`${baseUrl}/api/capture/text`, {
          method: "POST",
          headers: readOnlyHeaders,
          body: JSON.stringify({ text: "kopi" }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/capture/voice`, {
          method: "POST",
          headers: { authorization: "Bearer read-only", "content-type": "audio/wav" },
          body: createTestWavBuffer(),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/capture/undo`, {
          method: "POST",
          headers: readOnlyHeaders,
          body: "{}",
        })
      ).status,
    ).toBe(403);

    const recapRes = await fetch(`${baseUrl}/api/capture/recap?period=today`, {
      headers: { authorization: "Bearer read-only" },
    });
    expect(recapRes.status).toBe(200);
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.live("captures text, undoes, and queries recap over HTTP", () => {
  const capturedInputs: Array<unknown> = [];
  const undoInputs: Array<unknown> = [];
  const recapInputs: Array<unknown> = [];
  const routes = makeTestServices({
    captureImpl: (input) => {
      capturedInputs.push(input);
      return Effect.succeed(sampleAddResult);
    },
    undoImpl: (input) => {
      undoInputs.push(input);
      return Effect.succeed(sampleUndoResult);
    },
    recapImpl: (input) => {
      recapInputs.push(input);
      return Effect.succeed(sampleRecapResult);
    },
  });

  return withServer(routes, async (baseUrl) => {
    const authHeaders = { authorization: "Bearer operate", "content-type": "application/json" };

    const textRes = await fetch(`${baseUrl}/api/capture/text`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        text: "Beli kopi 25rb",
        projectHint: "Orbis",
        currencyOverride: "IDR",
      }),
    });
    expect(textRes.status, await textRes.clone().text()).toBe(200);
    expect(await textRes.json()).toEqual(sampleAddResult);
    expect(capturedInputs).toEqual([
      {
        text: "Beli kopi 25rb",
        source: "http_text",
        projectHint: "Orbis",
        currencyOverride: "IDR",
      },
    ]);

    const badTextRes = await fetch(`${baseUrl}/api/capture/text`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ text: "   " }),
    });
    expect(badTextRes.status).toBe(400);

    const undoRes = await fetch(`${baseUrl}/api/capture/undo`, {
      method: "POST",
      headers: { authorization: "Bearer operate" },
    });
    expect(undoRes.status).toBe(200);
    expect(await undoRes.json()).toEqual(sampleUndoResult);
    expect(undoInputs).toEqual([{}]);

    const recapRes = await fetch(
      `${baseUrl}/api/capture/recap?period=week&kind=expense&projectName=Orbis&currency=IDR`,
      {
        headers: { authorization: "Bearer operate" },
      },
    );
    expect(recapRes.status).toBe(200);
    expect(await recapRes.json()).toEqual(sampleRecapResult);
    expect(recapInputs).toEqual([
      { period: "week", kind: "expense", projectName: "Orbis", currency: "IDR" },
    ]);

    const badRecapRes = await fetch(`${baseUrl}/api/capture/recap?period=invalid`, {
      headers: { authorization: "Bearer operate" },
    });
    expect(badRecapRes.status).toBe(400);
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
});

it.live("handles raw audio, multipart audio, and 15 MiB size limit on /api/capture/voice", () => {
  const transcribe = vi.fn(() => Effect.succeed("Beli kopi susu 25rb"));
  const capturedInputs: Array<unknown> = [];
  const routes = makeTestServices({
    transcribeImpl: transcribe,
    captureImpl: (input) => {
      capturedInputs.push(input);
      return Effect.succeed(sampleAddResult);
    },
  });

  return withServer(routes, async (baseUrl) => {
    const wavBytes = createTestWavBuffer();

    const rawRes = await fetch(`${baseUrl}/api/capture/voice`, {
      method: "POST",
      headers: {
        authorization: "Bearer operate",
        "content-type": "audio/wav",
      },
      body: wavBytes,
    });
    expect(rawRes.status, await rawRes.clone().text()).toBe(200);
    const rawBody = (await rawRes.json()) as {
      transcript: string;
      capture: LifeCaptureAddResult;
      spokenReply: string;
    };
    expect(rawBody.transcript).toBe("Beli kopi susu 25rb");
    expect(rawBody.capture).toEqual(sampleAddResult);
    expect(rawBody.spokenReply).toContain("Logged expense");

    const form = new FormData();
    form.append("audio", new File([wavBytes], "note.wav", { type: "audio/wav" }));
    form.append("projectHint", "Personal");
    const multipartRes = await fetch(`${baseUrl}/api/capture/voice`, {
      method: "POST",
      headers: { authorization: "Bearer operate" },
      body: form,
    });
    expect(multipartRes.status).toBe(200);
    expect(capturedInputs).toEqual([
      { text: "Beli kopi susu 25rb", source: "http_voice" },
      { text: "Beli kopi susu 25rb", source: "http_voice", projectHint: "Personal" },
    ]);

    const missingAudioForm = new FormData();
    missingAudioForm.append("projectHint", "Personal");
    const missingAudioRes = await fetch(`${baseUrl}/api/capture/voice`, {
      method: "POST",
      headers: { authorization: "Bearer operate" },
      body: missingAudioForm,
    });
    expect(missingAudioRes.status).toBe(400);

    const unsupportedRes = await fetch(`${baseUrl}/api/capture/voice`, {
      method: "POST",
      headers: { authorization: "Bearer operate", "content-type": "text/plain" },
      body: "not audio",
    });
    expect(unsupportedRes.status).toBe(415);

    const oversized = new Uint8Array(MAX_AUDIO_DECODE_INPUT_BYTES + 1);
    const tooLargeRes = await fetch(`${baseUrl}/api/capture/voice`, {
      method: "POST",
      headers: { authorization: "Bearer operate", "content-type": "audio/wav" },
      body: oversized,
    });
    expect(tooLargeRes.status).toBe(413);
    expect(transcribe).toHaveBeenCalledTimes(2);
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
});
