import { isVoiceStopPhrase } from "./autonomyPolicy.ts";
import { parseMoneyAmount } from "./lifeCaptureParser.ts";

export type OrbisFastIntentKind =
  | "stop"
  | "daily_brief"
  | "recall"
  | "calendar"
  | "predictions"
  | "life_recap"
  | "life_capture"
  | "chat";

export interface OrbisFastIntent {
  readonly kind: OrbisFastIntentKind;
  readonly arg: string;
}

export interface DecodedTurnAudioFrame {
  readonly turnId: number;
  readonly payload: Uint8Array;
}

export interface StripOrbisWakeWordResult {
  readonly matched: boolean;
  readonly remainder: string;
}

const DEFAULT_MAX_SPEECH_CLAUSE_CHARS = 140;

const DAILY_BRIEF_INTENT_PATTERN =
  /\b(?:brief\s+pagi|morning\s+brief|ringkasan\s+hari\s+ini|daily\s+brief|briefing)\b/i;
const RECALL_INTENT_PATTERN =
  /\b(?:cari\s+catatan\s+|kapan\s+terakhir\s+|recall\s+|ingat\s+|remember\s+when(?:\s+|$))([\s\S]*)$/i;
const CALENDAR_INTENT_PATTERN =
  /\b(?:jadwal|agenda|meeting|rapat|calendar|kalender|acara|schedule)\b/i;
const PREDICTIONS_INTENT_PATTERN =
  /\b(?:prediksi|predictions?|insights?|alerts?|tagihan|pengingat tagihan|bills?|anomal(?:y|ies))\b/i;
const LIFE_RECAP_INTENT_PATTERN =
  /\b(?:rekap|recap|ringkasan pengeluaran|total pengeluaran|total pemasukan|summary|how much did i spend|pengeluaran bulan|pengeluaran hari|pengeluaran minggu|pemasukan bulan)\b/i;
const LIFE_CAPTURE_CUE_PATTERN =
  /\b(?:(?:catat|catet|note|log|record|simpan|ingatkan|beli|bayar|keluar|makan|dapat|spent|bought|paid|earned)\s+|terima gaji\b)/i;

const BUILTIN_WAKE_WORDS = [
  "hey orbis",
  "hai orbis",
  "halo orbis",
  "ok orbis",
  "oke orbis",
  "orbis",
] as const;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function splitLongTextByBoundaries(text: string, maxChars: number): ReadonlyArray<string> {
  const words = text.split(/\s+/u).filter((word) => word.length > 0);
  if (words.length === 0) return [];

  const chunks: Array<string> = [];
  let current = "";

  const pushChunk = (chunk: string) => {
    const trimmed = chunk.trim();
    if (trimmed.length > 0) chunks.push(trimmed);
  };

  for (const word of words) {
    if (word.length > maxChars) {
      if (current.length > 0) {
        pushChunk(current);
        current = "";
      }
      for (let i = 0; i < word.length; i += maxChars) {
        pushChunk(word.slice(i, i + maxChars));
      }
      continue;
    }

    const candidate = current.length === 0 ? word : `${current} ${word}`;
    if (candidate.length <= maxChars) {
      current = candidate;
    } else {
      pushChunk(current);
      current = word;
    }
  }

  if (current.length > 0) {
    pushChunk(current);
  }
  return chunks;
}

function splitOverlongClause(clause: string, maxChars: number): ReadonlyArray<string> {
  if (clause.length <= maxChars) return [clause];

  const commaSegments = clause
    .split(/(?<=,)\s+/u)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);

  if (commaSegments.length <= 1) {
    return splitLongTextByBoundaries(clause, maxChars);
  }

  const out: Array<string> = [];
  let current = "";

  for (const segment of commaSegments) {
    if (segment.length > maxChars) {
      if (current.length > 0) {
        out.push(current);
        current = "";
      }
      out.push(...splitLongTextByBoundaries(segment, maxChars));
      continue;
    }

    const candidate = current.length === 0 ? segment : `${current} ${segment}`;
    if (candidate.length <= maxChars) {
      current = candidate;
    } else {
      out.push(current);
      current = segment;
    }
  }

  if (current.length > 0) {
    out.push(current);
  }
  return out;
}

export function encodeTurnAudioFrame(turnId: number, payload: Uint8Array): Uint8Array {
  const frame = new Uint8Array(4 + payload.byteLength);
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  view.setUint32(0, turnId >>> 0, false);
  frame.set(payload, 4);
  return frame;
}

export function decodeTurnAudioFrame(frame: Uint8Array): DecodedTurnAudioFrame | null {
  if (frame.byteLength < 4) {
    return null;
  }
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  return {
    turnId: view.getUint32(0, false),
    payload: frame.subarray(4),
  };
}

export function splitSpeechClauses(
  text: string,
  maxClauseChars = DEFAULT_MAX_SPEECH_CLAUSE_CHARS,
): ReadonlyArray<string> {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return [];
  }

  const safeMax =
    Number.isFinite(maxClauseChars) && maxClauseChars >= 1
      ? Math.floor(maxClauseChars)
      : DEFAULT_MAX_SPEECH_CLAUSE_CHARS;

  const lines = trimmed
    .split(/\n+/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const clauses: Array<string> = [];
  for (const line of lines) {
    const sentences = line
      .split(/(?<=[.?!;])\s+/u)
      .map((part) => part.trim())
      .filter((part) => part.length > 0);

    for (const sentence of sentences) {
      clauses.push(...splitOverlongClause(sentence, safeMax));
    }
  }

  return clauses;
}

export function stripOrbisWakeWord(
  text: string,
  customWakeWord?: string,
): StripOrbisWakeWordResult {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return { matched: false, remainder: "" };
  }

  const custom = customWakeWord?.trim() ?? "";
  const candidates: Array<string> = [...BUILTIN_WAKE_WORDS];
  if (custom.length > 0) {
    candidates.push(custom);
  }

  // Sort longest first so multi-word triggers ("hey orbis", custom phrases) win over "orbis".
  const uniqueSorted = [...new Set(candidates.map((item) => item.toLowerCase()))].sort(
    (a, b) => b.length - a.length,
  );

  for (const phrase of uniqueSorted) {
    const flexPattern = phrase
      .split(/\s+/u)
      .map((part) => escapeRegex(part))
      .join("[\\s,]+");
    const regex = new RegExp(`^${flexPattern}(?=$|[\\s,.:;!?\\u2014-])`, "iu");
    const match = regex.exec(trimmed);
    if (match !== null) {
      const remainder = trimmed
        .slice(match[0].length)
        .replace(/^[\s,.:;!?—-]+/u, "")
        .trim();
      return { matched: true, remainder };
    }
  }

  return { matched: false, remainder: trimmed };
}

export function classifyOrbisFastIntent(text: string): OrbisFastIntent {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return { kind: "chat", arg: "" };
  }

  if (isVoiceStopPhrase(trimmed)) {
    return { kind: "stop", arg: trimmed };
  }

  if (DAILY_BRIEF_INTENT_PATTERN.test(trimmed)) {
    return { kind: "daily_brief", arg: trimmed };
  }

  const recallMatch = RECALL_INTENT_PATTERN.exec(trimmed);
  if (recallMatch !== null) {
    const query = (recallMatch[1] ?? "").replace(/^[:,-]\s*/, "").trim();
    return { kind: "recall", arg: query };
  }

  if (CALENDAR_INTENT_PATTERN.test(trimmed)) {
    return { kind: "calendar", arg: trimmed };
  }

  if (PREDICTIONS_INTENT_PATTERN.test(trimmed)) {
    return { kind: "predictions", arg: trimmed };
  }

  if (LIFE_RECAP_INTENT_PATTERN.test(trimmed)) {
    return { kind: "life_recap", arg: trimmed };
  }

  if (LIFE_CAPTURE_CUE_PATTERN.test(trimmed)) {
    return { kind: "life_capture", arg: trimmed };
  }

  const parsedMoney = parseMoneyAmount(trimmed);
  if (parsedMoney !== null && parsedMoney.amount > 0) {
    return { kind: "life_capture", arg: trimmed };
  }

  return { kind: "chat", arg: trimmed };
}

export function float32ToPcm16(samples: Float32Array): Uint8Array {
  const out = new Uint8Array(samples.length * 2);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  for (let i = 0; i < samples.length; i += 1) {
    const raw = samples[i] ?? 0;
    const clamped = Number.isFinite(raw) ? Math.max(-1, Math.min(1, raw)) : 0;
    const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    view.setInt16(i * 2, int16, true);
  }
  return out;
}

export function pcm16ToFloat32(pcm16Bytes: Uint8Array): Float32Array {
  const sampleCount = Math.floor(pcm16Bytes.byteLength / 2);
  const out = new Float32Array(sampleCount);
  const view = new DataView(pcm16Bytes.buffer, pcm16Bytes.byteOffset, sampleCount * 2);
  for (let i = 0; i < sampleCount; i += 1) {
    const int16 = view.getInt16(i * 2, true);
    out[i] = int16 < 0 ? int16 / 32768 : int16 / 32767;
  }
  return out;
}
