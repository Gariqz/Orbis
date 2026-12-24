import { describe, expect, it, vi } from "vite-plus/test";

import {
  createRelayHandler,
  FREE_DAILY_NEURONS,
  InMemoryRateLimiter,
  MAX_AUDIO_BYTES,
  RATE_LIMIT_MAX_ENTRIES,
  RATE_LIMIT_MAX_REQUESTS,
  WHISPER_MODEL,
  type RelayAiBinding,
  type RelayEnv,
} from "./index.ts";

function makeAudioRequest(
  body: BodyInit | null,
  options: {
    readonly contentType?: string | null;
    readonly headers?: Record<string, string>;
    readonly ip?: string;
  } = {},
): Request {
  const headers = new Headers(options.headers);
  if (options.contentType !== null) {
    headers.set("Content-Type", options.contentType ?? "audio/wav");
  }
  if (options.ip) {
    headers.set("CF-Connecting-IP", options.ip);
  }
  return new Request("https://orbis-voice-relay.example.workers.dev/v1/transcribe", {
    method: "POST",
    headers,
    body,
  });
}

describe("orbis-voice-relay", () => {
  it("returns model and free daily neuron budget on GET /health", async () => {
    const fetch = createRelayHandler();
    const res = await fetch(
      new Request("https://orbis-voice-relay.example.workers.dev/health"),
      {},
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({
      ok: true,
      model: WHISPER_MODEL,
      freeDailyNeurons: FREE_DAILY_NEURONS,
    });
  });

  it("rejects empty request bodies with 400", async () => {
    const run = vi.fn<RelayAiBinding["run"]>();
    const fetch = createRelayHandler();
    const res = await fetch(makeAudioRequest(new Uint8Array(0)), { AI: { run } });
    expect(res.status).toBe(400);
    expect(run).not.toHaveBeenCalled();
  });

  it("rejects payloads larger than 2 MiB with 413", async () => {
    const run = vi.fn<RelayAiBinding["run"]>();
    const fetch = createRelayHandler();
    const oversized = new Uint8Array(MAX_AUDIO_BYTES + 1);
    const res = await fetch(makeAudioRequest(oversized), { AI: { run } });
    expect(res.status).toBe(413);
    expect(run).not.toHaveBeenCalled();
  });

  it("rejects unsupported Content-Type headers with 415", async () => {
    const run = vi.fn<RelayAiBinding["run"]>();
    const fetch = createRelayHandler();

    const jsonRes = await fetch(
      makeAudioRequest(JSON.stringify({ audio: [1, 2, 3] }), { contentType: "application/json" }),
      { AI: { run } },
    );
    expect(jsonRes.status).toBe(415);

    const missingRes = await fetch(
      makeAudioRequest(new Uint8Array([1, 2, 3]), { contentType: null }),
      { AI: { run } },
    );
    expect(missingRes.status).toBe(415);
    expect(run).not.toHaveBeenCalled();
  });

  it("enforces optional ORBIS_RELAY_SHARED_SECRET via X-Orbis-Relay-Key", async () => {
    const run = vi.fn<RelayAiBinding["run"]>().mockResolvedValue({ text: "Halo Orbis" });
    const fetch = createRelayHandler();
    const env: RelayEnv = {
      AI: { run },
      ORBIS_RELAY_SHARED_SECRET: "super-secret-relay-key",
    };

    const missingRes = await fetch(makeAudioRequest(new Uint8Array([1, 2, 3])), env);
    expect(missingRes.status).toBe(401);

    const wrongLengthRes = await fetch(
      makeAudioRequest(new Uint8Array([1, 2, 3]), {
        headers: { "X-Orbis-Relay-Key": "short" },
      }),
      env,
    );
    expect(wrongLengthRes.status).toBe(401);

    const wrongRes = await fetch(
      makeAudioRequest(new Uint8Array([1, 2, 3]), {
        headers: { "X-Orbis-Relay-Key": "super-secret-relay-kex" },
      }),
      env,
    );
    expect(wrongRes.status).toBe(401);
    expect(run).not.toHaveBeenCalled();

    const okRes = await fetch(
      makeAudioRequest(new Uint8Array([1, 2, 3]), {
        headers: { "X-Orbis-Relay-Key": "super-secret-relay-key" },
      }),
      env,
    );
    expect(okRes.status).toBe(200);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("enforces per-IP sliding-window rate limits with Retry-After and bounded map", async () => {
    let currentMs = 1_000_000;
    const rateLimiter = new InMemoryRateLimiter({ now: () => currentMs });
    const run = vi.fn<RelayAiBinding["run"]>().mockResolvedValue({ text: "ok" });
    const fetch = createRelayHandler({ rateLimiter });
    const env: RelayEnv = { AI: { run } };

    for (let i = 0; i < RATE_LIMIT_MAX_REQUESTS; i += 1) {
      const res = await fetch(
        makeAudioRequest(new Uint8Array([1, 2, 3]), { ip: "203.0.113.10" }),
        env,
      );
      expect(res.status).toBe(200);
    }

    const blockedRes = await fetch(
      makeAudioRequest(new Uint8Array([1, 2, 3]), { ip: "203.0.113.10" }),
      env,
    );
    expect(blockedRes.status).toBe(429);
    expect(Number(blockedRes.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);

    // A different IP is unaffected.
    const otherIpRes = await fetch(
      makeAudioRequest(new Uint8Array([1, 2, 3]), { ip: "203.0.113.11" }),
      env,
    );
    expect(otherIpRes.status).toBe(200);

    // Advancing past the 60s window allows requests again.
    currentMs += 60_001;
    const recoveredRes = await fetch(
      makeAudioRequest(new Uint8Array([1, 2, 3]), { ip: "203.0.113.10" }),
      env,
    );
    expect(recoveredRes.status).toBe(200);

    // Map size stays bounded at RATE_LIMIT_MAX_ENTRIES.
    const boundedLimiter = new InMemoryRateLimiter({ now: () => currentMs });
    for (let i = 0; i < RATE_LIMIT_MAX_ENTRIES + 50; i += 1) {
      boundedLimiter.check(`198.51.100.${i}`);
    }
    expect(boundedLimiter.size).toBe(RATE_LIMIT_MAX_ENTRIES);
  });

  it("transcribes audio via Workers AI, passes language header, and returns Cache-Control: no-store", async () => {
    const run = vi
      .fn<RelayAiBinding["run"]>()
      .mockResolvedValue({ text: "  Catat kopi 25 ribu  " });
    const fetch = createRelayHandler();
    const audioBytes = new Uint8Array([10, 20, 30, 40]);

    const res = await fetch(
      makeAudioRequest(audioBytes, {
        contentType: "application/octet-stream",
        headers: { "X-Orbis-Language": "id" },
      }),
      { AI: { run } },
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(run).toHaveBeenCalledWith(WHISPER_MODEL, {
      audio: btoa(String.fromCharCode(10, 20, 30, 40)),
      task: "transcribe",
      vad_filter: true,
      language: "id",
    });
    expect(await res.json()).toEqual({
      text: "Catat kopi 25 ribu",
      provider: "cloudflare-workers-ai",
      model: WHISPER_MODEL,
    });
  });
});
