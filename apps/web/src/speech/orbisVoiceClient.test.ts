import { encodeTurnAudioFrame } from "@t3tools/shared/orbisVoice";
import { describe, expect, it } from "vite-plus/test";

import {
  buildOrbisVoiceWsUrl,
  computeRmsEnergy,
  createInitialOrbisVoiceUiState,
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
});

describe("computeRmsEnergy", () => {
  it("returns 0 for empty or silent samples and clamps to 0..1", () => {
    expect(computeRmsEnergy(new Float32Array(0))).toBe(0);
    expect(computeRmsEnergy(new Float32Array([0, 0, 0, 0]))).toBe(0);
    expect(computeRmsEnergy(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5, 5);
    expect(computeRmsEnergy(new Float32Array([3, -3]))).toBe(1);
  });
});
