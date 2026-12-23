import { encodeTurnAudioFrame } from "@t3tools/shared/orbisVoice";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  buildOrbisVoiceWsUrl,
  computeRmsEnergy,
  createInitialOrbisVoiceUiState,
  createOrbisVoiceController,
  type OrbisVoiceUiState,
  reduceOrbisVoiceEvent,
  shouldAcceptAudioFrame,
} from "./orbisVoiceClient";

describe("buildOrbisVoiceWsUrl", () => {
  it("converts http: to ws: and appends ORBIS_VOICE_WS_PATH", () => {
    expect(buildOrbisVoiceWsUrl("http://localhost:3773")).toBe(
      "ws://localhost:3773/ws/orbis-voice",
    );
  });

  it("converts https: to wss: and strips trailing slash", () => {
    expect(buildOrbisVoiceWsUrl("https://orbis.tailnet.ts.net/")).toBe(
      "wss://orbis.tailnet.ts.net/ws/orbis-voice",
    );
  });

  it("preserves base path prefix with or without trailing slash", () => {
    expect(buildOrbisVoiceWsUrl("https://orbis.example.com/proxy/3773")).toBe(
      "wss://orbis.example.com/proxy/3773/ws/orbis-voice",
    );
    expect(buildOrbisVoiceWsUrl("https://orbis.example.com/proxy/3773/")).toBe(
      "wss://orbis.example.com/proxy/3773/ws/orbis-voice",
    );
  });

  it("adds token query parameter only when provided and non-empty", () => {
    expect(buildOrbisVoiceWsUrl("http://localhost:3773", null)).toBe(
      "ws://localhost:3773/ws/orbis-voice",
    );
    expect(buildOrbisVoiceWsUrl("http://localhost:3773", "   ")).toBe(
      "ws://localhost:3773/ws/orbis-voice",
    );
    expect(buildOrbisVoiceWsUrl("https://orbis.example.com", "secret-token")).toBe(
      "wss://orbis.example.com/ws/orbis-voice?token=secret-token",
    );
  });
});

describe("shouldAcceptAudioFrame", () => {
  it("rejects frames shorter than 4 bytes", () => {
    expect(shouldAcceptAudioFrame(new Uint8Array([1, 2, 3]), 1)).toEqual({
      accept: false,
      payload: null,
    });
  });

  it("rejects frames whose turnId does not match activeTurnId", () => {
    const frame = encodeTurnAudioFrame(2, new Uint8Array([10, 20, 30]));
    expect(shouldAcceptAudioFrame(frame, 3)).toEqual({
      accept: false,
      payload: null,
    });
  });

  it("accepts frames matching activeTurnId and returns payload", () => {
    const payload = new Uint8Array([10, 20, 30, 40]);
    const frame = encodeTurnAudioFrame(5, payload);
    const result = shouldAcceptAudioFrame(frame, 5);
    expect(result.accept).toBe(true);
    expect(result.payload).toEqual(payload);
  });
});

describe("reduceOrbisVoiceEvent", () => {
  it("transitions across ready, transcript, assistant deltas, tool pills, turn_done, and error", () => {
    let state = createInitialOrbisVoiceUiState();
    state = { ...state, phase: "connecting" };

    state = reduceOrbisVoiceEvent(state, {
      type: "ready",
      resolvedMode: "fast_free",
      ttsEngine: "edge-tts",
      sttAvailable: true,
      greeting: "Orbis Live ready.",
    });
    expect(state.phase).toBe("listening");
    expect(state.resolvedMode).toBe("fast_free");
    expect(state.ttsEngine).toBe("edge-tts");
    expect(state.sttAvailable).toBe(true);
    expect(state.greeting).toBe("Orbis Live ready.");

    state = reduceOrbisVoiceEvent(state, {
      type: "user_transcript",
      turnId: 1,
      text: "Check my calendar",
      final: true,
    });
    expect(state.activeTurnId).toBe(1);
    expect(state.userSubtitle).toBe("Check my calendar");

    state = reduceOrbisVoiceEvent(state, {
      type: "state",
      phase: "thinking",
      turnId: 1,
    });
    expect(state.phase).toBe("thinking");

    state = reduceOrbisVoiceEvent(state, {
      type: "tool_pill",
      turnId: 1,
      label: "Calendar",
      status: "running",
    });
    expect(state.toolPills).toEqual([{ label: "Calendar", status: "running" }]);

    state = reduceOrbisVoiceEvent(state, {
      type: "tool_pill",
      turnId: 1,
      label: "Calendar",
      status: "done",
    });
    expect(state.toolPills).toEqual([{ label: "Calendar", status: "done" }]);

    state = reduceOrbisVoiceEvent(state, {
      type: "assistant_delta",
      turnId: 1,
      text: "You have ",
      final: false,
    });
    state = reduceOrbisVoiceEvent(state, {
      type: "assistant_delta",
      turnId: 1,
      text: "two meetings.",
      final: true,
    });
    expect(state.assistantSubtitle).toBe("You have two meetings.");

    state = reduceOrbisVoiceEvent(state, {
      type: "turn_done",
      turnId: 1,
      latencyMs: 320,
      fastPath: true,
    });
    expect(state.latencyMs).toBe(320);

    // Stale turnId events are ignored once turn 2 starts.
    state = reduceOrbisVoiceEvent(state, {
      type: "state",
      phase: "listening",
      turnId: 2,
    });
    state = reduceOrbisVoiceEvent(state, {
      type: "assistant_delta",
      turnId: 1,
      text: "stale",
      final: true,
    });
    expect(state.activeTurnId).toBe(2);
    expect(state.assistantSubtitle).toBe("");

    state = reduceOrbisVoiceEvent(state, {
      type: "error",
      turnId: 2,
      message: "Connection interrupted",
    });
    expect(state.phase).toBe("error");
    expect(state.errorMessage).toBe("Connection interrupted");
  });

  it("handles wake_ack, wake_miss, and follow_up_window cleanly", () => {
    let state: OrbisVoiceUiState = {
      ...createInitialOrbisVoiceUiState(),
      phase: "listening",
      activeTurnId: 1,
      userSubtitle: "Previous question",
      assistantSubtitle: "Previous answer",
      standbyWakeWord: true,
    };

    // wake_miss keeps listening cleanly without overwriting subtitles or raising errors
    state = reduceOrbisVoiceEvent(state, {
      type: "wake_miss",
      turnId: 2,
    });
    expect(state.phase).toBe("listening");
    expect(state.activeTurnId).toBe(2);
    expect(state.userSubtitle).toBe("Previous question");
    expect(state.assistantSubtitle).toBe("Previous answer");
    expect(state.errorMessage).toBeNull();
    expect(state.standbyWakeWord).toBe(true);

    // wake_ack exits standby wake-word mode and clears error state
    state = reduceOrbisVoiceEvent(
      { ...state, errorMessage: "stale error" },
      {
        type: "wake_ack",
        turnId: 3,
        matchedPhrase: "orbis",
      },
    );
    expect(state.phase).toBe("listening");
    expect(state.activeTurnId).toBe(3);
    expect(state.standbyWakeWord).toBe(false);
    expect(state.errorMessage).toBeNull();

    // follow_up_window records remaining follow-up duration
    state = reduceOrbisVoiceEvent(state, {
      type: "follow_up_window",
      turnId: 3,
      durationMs: 6000,
    });
    expect(state.followUpRemainingMs).toBe(6000);
    expect(state.standbyWakeWord).toBe(false);

    // stale turnId wake events are ignored
    const stale = reduceOrbisVoiceEvent(state, {
      type: "follow_up_window",
      turnId: 2,
      durationMs: 9000,
    });
    expect(stale.followUpRemainingMs).toBe(6000);
  });

  it("handles agent_thread, approval_prompt, and clears pendingApproval on turn_done and user_transcript", () => {
    let state = createInitialOrbisVoiceUiState();
    expect(state.activeThread).toBeNull();
    expect(state.pendingApproval).toBeNull();

    state = reduceOrbisVoiceEvent(state, {
      type: "agent_thread",
      turnId: 1,
      projectId: "proj_1",
      threadId: "thread_1",
      projectTitle: "T3 Code",
      runId: "run_1",
    });
    expect(state.activeThread).toEqual({
      projectId: "proj_1",
      threadId: "thread_1",
      projectTitle: "T3 Code",
      runId: "run_1",
    });

    state = reduceOrbisVoiceEvent(state, {
      type: "approval_prompt",
      turnId: 1,
      requestId: "req_1",
      summary: "Run git push to origin",
      risk: "high",
    });
    expect(state.pendingApproval).toEqual({
      requestId: "req_1",
      summary: "Run git push to origin",
      risk: "high",
    });

    // Stale turn events do not overwrite activeThread or pendingApproval.
    const staleThread = reduceOrbisVoiceEvent(state, {
      type: "agent_thread",
      turnId: 0,
      projectId: "proj_old",
      threadId: "thread_old",
      projectTitle: "Old",
    });
    expect(staleThread.activeThread?.threadId).toBe("thread_1");

    const staleApproval = reduceOrbisVoiceEvent(state, {
      type: "approval_prompt",
      turnId: 0,
      requestId: "req_old",
      summary: "Old prompt",
      risk: "low",
    });
    expect(staleApproval.pendingApproval?.requestId).toBe("req_1");

    // turn_done clears pendingApproval while preserving activeThread.
    state = reduceOrbisVoiceEvent(state, {
      type: "turn_done",
      turnId: 1,
      latencyMs: 210,
      fastPath: false,
    });
    expect(state.pendingApproval).toBeNull();
    expect(state.activeThread?.threadId).toBe("thread_1");

    // user_transcript also clears any pendingApproval cleanly.
    state = reduceOrbisVoiceEvent(state, {
      type: "approval_prompt",
      turnId: 2,
      requestId: "req_2",
      summary: "Install dependency",
      risk: "medium",
    });
    expect(state.pendingApproval?.requestId).toBe("req_2");

    state = reduceOrbisVoiceEvent(state, {
      type: "user_transcript",
      turnId: 3,
      text: "yes go ahead",
      final: true,
    });
    expect(state.pendingApproval).toBeNull();
  });
});

describe("createOrbisVoiceController wake-word standby & follow-up", () => {
  const originalWebSocket = globalThis.WebSocket;
  const originalWindow = globalThis.window;

  afterEach(() => {
    vi.useRealTimers();
    globalThis.WebSocket = originalWebSocket;
    globalThis.window = originalWindow;
  });

  it("gates SpeechRecognition utterances by wake word and skips gate during armed & follow-up windows", async () => {
    vi.useFakeTimers();

    const sentMessages: Array<Record<string, unknown>> = [];
    const wsMessageListeners: Array<(event: { data: string }) => void> = [];

    class MockWebSocket {
      static readonly OPEN = 1;
      static readonly CONNECTING = 0;
      readyState = 1;
      binaryType = "arraybuffer";
      private openListeners: Array<() => void> = [];

      constructor(_url: string) {
        queueMicrotask(() => {
          for (const listener of this.openListeners) listener();
        });
      }

      addEventListener(type: string, listener: (event: never) => void) {
        if (type === "open") {
          this.openListeners.push(listener as () => void);
        } else if (type === "message") {
          wsMessageListeners.push(listener as unknown as (event: { data: string }) => void);
        }
      }

      send(data: string) {
        sentMessages.push(JSON.parse(data) as Record<string, unknown>);
      }

      close() {
        this.readyState = 3;
      }
    }

    let activeRecognition: {
      onresult:
        | ((event: {
            resultIndex: number;
            results: Array<{ isFinal: boolean; length: number; 0: { transcript: string } }>;
          }) => void)
        | null;
      start: () => void;
      abort: () => void;
    } | null = null;

    class MockSpeechRecognition {
      continuous = false;
      interimResults = false;
      lang = "";
      onresult = null;
      onerror = null;
      onend = null;
      onsoundstart = null;
      start() {
        activeRecognition = this;
      }
      stop() {}
      abort() {}
    }

    globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;
    globalThis.window = {
      SpeechRecognition: MockSpeechRecognition,
    } as unknown as Window & typeof globalThis;

    let latestState: OrbisVoiceUiState = createInitialOrbisVoiceUiState();
    const controller = createOrbisVoiceController({
      resolveWsUrl: () => "ws://localhost:3773/ws/orbis-voice",
      requireWakeWord: true,
      wakeWord: "orbis",
      activeProjectId: "proj_initial",
      activeThreadId: "thread_initial",
      onStateChange: (next) => {
        latestState = next;
      },
    });

    await controller.start();

    expect(sentMessages[0]).toMatchObject({
      type: "start",
      requireWakeWord: true,
      wakeWord: "orbis",
      activeProjectId: "proj_initial",
      activeThreadId: "thread_initial",
    });
    expect(latestState.standbyWakeWord).toBe(true);

    controller.updateContext?.({
      activeProjectId: "proj_next",
      activeThreadId: "thread_next",
    });
    expect(sentMessages[1]).toEqual({
      type: "context_update",
      activeProjectId: "proj_next",
      activeThreadId: "thread_next",
    });
    sentMessages.length = 1;

    const emitSpeech = (transcript: string, isFinal = true) => {
      activeRecognition?.onresult?.({
        resultIndex: 0,
        results: [{ isFinal, length: 1, 0: { transcript } }],
      });
    };

    // Unrelated speech in standby is ignored without touching subtitles or sending messages.
    emitSpeech("hello world", true);
    expect(latestState.userSubtitle).toBe("");
    expect(sentMessages).toHaveLength(1);

    // Standalone wake word arms the 8s window.
    emitSpeech("Hey Orbis", true);
    expect(latestState.phase).toBe("listening");
    expect(latestState.standbyWakeWord).toBe(false);
    expect(latestState.userSubtitle).toBe("");
    expect(sentMessages).toHaveLength(1);

    // Follow-up sentence inside the armed window goes straight through.
    emitSpeech("check my calendar", true);
    expect(latestState.userSubtitle).toBe("check my calendar");
    expect(sentMessages).toHaveLength(2);
    expect(sentMessages[1]).toMatchObject({
      type: "utterance_text",
      text: "orbis check my calendar",
    });

    const emitServerEvent = (payload: unknown) => {
      const event = { data: JSON.stringify(payload) };
      for (const listener of wsMessageListeners) {
        listener(event);
      }
    };

    // Server emits follow_up_window followed by listening state, keeping gate open for follow-up utterances.
    emitServerEvent({ type: "follow_up_window", turnId: 1, durationMs: 6000 });
    emitServerEvent({ type: "state", phase: "listening", turnId: 1 });
    expect(latestState.followUpRemainingMs).toBe(6000);
    expect(latestState.standbyWakeWord).toBe(false);

    emitSpeech("and tomorrow", true);
    expect(latestState.userSubtitle).toBe("and tomorrow");
    expect(sentMessages).toHaveLength(3);

    // Advancing past follow-up returns to wake-word standby, and wake+remainder strips prefix for UI.
    emitServerEvent({ type: "follow_up_window", turnId: 2, durationMs: 2000 });
    emitServerEvent({ type: "state", phase: "listening", turnId: 2 });
    vi.advanceTimersByTime(2001);
    expect(latestState.standbyWakeWord).toBe(true);
    expect(latestState.followUpRemainingMs).toBe(0);

    emitSpeech("Orbis, what is the weather", true);
    expect(latestState.userSubtitle).toBe("what is the weather");
    expect(sentMessages).toHaveLength(4);

    controller.dispose();
  });
});

describe("computeRmsEnergy", () => {
  it("returns 0 for empty or silent samples and clamps to 0..1", () => {
    expect(computeRmsEnergy(new Float32Array(0))).toBe(0);
    expect(computeRmsEnergy(new Float32Array([0, 0, 0, 0]))).toBe(0);
    expect(computeRmsEnergy(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5, 5);
    expect(computeRmsEnergy(new Float32Array([3, -3]))).toBe(1);
  });
});
