export const WHISPER_MODEL = "@cf/openai/whisper-large-v3-turbo";
export const FREE_DAILY_NEURONS = 10_000;
export const MAX_AUDIO_BYTES = 2 * 1024 * 1024;
export const RATE_LIMIT_MAX_REQUESTS = 30;
export const RATE_LIMIT_WINDOW_MS = 60_000;
export const RATE_LIMIT_MAX_ENTRIES = 4096;

export interface WhisperRunInput {
  readonly audio: string;
  readonly task?: "transcribe" | "translate";
  readonly vad_filter?: boolean;
  readonly language?: string;
}

const BASE64_CHUNK_SIZE = 32_768;

function bytesToBase64(bytes: Uint8Array): string {
  const parts: Array<string> = [];
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_SIZE) {
    const slice = bytes.subarray(offset, offset + BASE64_CHUNK_SIZE);
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(""));
}

export interface WhisperRunResult {
  readonly text?: unknown;
}

export interface RelayAiBinding {
  run(model: string, input: WhisperRunInput): Promise<WhisperRunResult>;
}

export interface RelayEnv {
  readonly AI?: RelayAiBinding;
  readonly ORBIS_RELAY_SHARED_SECRET?: string;
}

export interface RateLimitCheckResult {
  readonly allowed: boolean;
  readonly retryAfterSeconds: number;
}

export interface RateLimiterOptions {
  readonly maxRequests?: number;
  readonly windowMs?: number;
  readonly maxEntries?: number;
  readonly now?: () => number;
}

export class InMemoryRateLimiter {
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly entries = new Map<string, Array<number>>();

  constructor(options: RateLimiterOptions = {}) {
    this.maxRequests = options.maxRequests ?? RATE_LIMIT_MAX_REQUESTS;
    this.windowMs = options.windowMs ?? RATE_LIMIT_WINDOW_MS;
    this.maxEntries = options.maxEntries ?? RATE_LIMIT_MAX_ENTRIES;
    this.now = options.now ?? (() => Date.now());
  }

  get size(): number {
    return this.entries.size;
  }

  check(key: string): RateLimitCheckResult {
    const currentMs = this.now();
    const cutoff = currentMs - this.windowMs;
    const existing = this.entries.get(key);
    const active = existing ? existing.filter((ts) => ts > cutoff) : [];

    if (active.length >= this.maxRequests) {
      this.entries.delete(key);
      this.entries.set(key, active);
      const oldest = active[0] ?? currentMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - currentMs) / 1000));
      return { allowed: false, retryAfterSeconds };
    }

    active.push(currentMs);
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      for (const [entryKey, timestamps] of this.entries) {
        if (timestamps.every((ts) => ts <= cutoff)) {
          this.entries.delete(entryKey);
        }
      }
      while (this.entries.size >= this.maxEntries) {
        const oldestKey = this.entries.keys().next().value;
        if (oldestKey === undefined) break;
        this.entries.delete(oldestKey);
      }
    }
    this.entries.set(key, active);
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

const textEncoder = new TextEncoder();

function constantTimeEqual(a: string, b: string): boolean {
  const aBytes = textEncoder.encode(a);
  const bBytes = textEncoder.encode(b);
  const maxLength = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < maxLength; i += 1) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
  }
  return diff === 0;
}

function jsonResponse(
  body: unknown,
  status: number,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function isAllowedAudioContentType(contentType: string | null): boolean {
  const mime = contentType?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return mime.startsWith("audio/") || mime === "application/octet-stream";
}

function resolveClientIp(request: Request): string {
  const cfIp = request.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;
  const forwarded = request.headers.get("x-forwarded-for")?.split(",", 1)[0]?.trim();
  return forwarded || "unknown";
}

function resolveLanguage(request: Request): string | undefined {
  const raw =
    request.headers.get("x-orbis-language") ??
    request.headers.get("x-language") ??
    request.headers.get("accept-language");
  const trimmed = raw?.trim().toLowerCase();
  if (!trimmed || trimmed === "auto") return undefined;
  const primary = trimmed.split(/[-_,;]/u, 1)[0]?.trim();
  return primary && /^[a-z]{2,3}$/u.test(primary) ? primary : undefined;
}

async function readBoundedAudioBytes(
  request: Request,
  maxBytes: number,
): Promise<
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly reason: "empty" | "too-large" }
> {
  const rawLength = request.headers.get("content-length");
  if (rawLength !== null) {
    const parsedLength = Number(rawLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      return { ok: false, reason: "too-large" };
    }
  }

  if (!request.body) {
    return { ok: false, reason: "empty" };
  }

  const reader = request.body.getReader();
  const chunks: Array<Uint8Array> = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (totalBytes + value.byteLength > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: "too-large" };
      }
      chunks.push(value);
      totalBytes += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) {
    return { ok: false, reason: "empty" };
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes };
}

export interface RelayHandlerOptions {
  readonly rateLimiter?: InMemoryRateLimiter;
}

export function createRelayHandler(
  options: RelayHandlerOptions = {},
): (request: Request, env: RelayEnv) => Promise<Response> {
  const rateLimiter = options.rateLimiter ?? new InMemoryRateLimiter();

  return async (request: Request, env: RelayEnv): Promise<Response> => {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      if (request.method !== "GET") {
        return jsonResponse({ error: "Method not allowed" }, 405, { Allow: "GET" });
      }
      return jsonResponse(
        {
          ok: true,
          model: WHISPER_MODEL,
          freeDailyNeurons: FREE_DAILY_NEURONS,
        },
        200,
      );
    }

    if (url.pathname !== "/v1/transcribe") {
      return jsonResponse({ error: "Not found" }, 404);
    }

    if (request.method !== "POST") {
      return jsonResponse({ error: "Method not allowed" }, 405, { Allow: "POST" });
    }

    const expectedSecret = env.ORBIS_RELAY_SHARED_SECRET ?? "";
    if (expectedSecret.length > 0) {
      const providedKey = request.headers.get("x-orbis-relay-key") ?? "";
      if (!constantTimeEqual(providedKey, expectedSecret)) {
        return jsonResponse({ error: "Unauthorized" }, 401);
      }
    }

    const limitResult = rateLimiter.check(resolveClientIp(request));
    if (!limitResult.allowed) {
      return jsonResponse({ error: "Rate limit exceeded" }, 429, {
        "Retry-After": String(limitResult.retryAfterSeconds),
      });
    }

    if (!isAllowedAudioContentType(request.headers.get("content-type"))) {
      return jsonResponse(
        { error: "Unsupported media type. Expected audio/* or application/octet-stream." },
        415,
      );
    }

    const audio = await readBoundedAudioBytes(request, MAX_AUDIO_BYTES);
    if (!audio.ok) {
      if (audio.reason === "too-large") {
        return jsonResponse({ error: "Audio payload exceeds 2 MiB limit." }, 413);
      }
      return jsonResponse({ error: "Audio body must not be empty." }, 400);
    }

    if (!env.AI) {
      return jsonResponse({ error: "Workers AI binding is not configured." }, 500);
    }

    const language = resolveLanguage(request);
    try {
      const aiResult = await env.AI.run(WHISPER_MODEL, {
        audio: bytesToBase64(audio.bytes),
        task: "transcribe",
        vad_filter: true,
        ...(language ? { language } : {}),
      });
      const text = typeof aiResult?.text === "string" ? aiResult.text.trim() : "";
      return jsonResponse(
        {
          text,
          provider: "cloudflare-workers-ai",
          model: WHISPER_MODEL,
        },
        200,
      );
    } catch {
      return jsonResponse({ error: "Transcription failed." }, 502);
    }
  };
}

const defaultFetch = createRelayHandler();

export default {
  fetch: defaultFetch,
};
