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

export type VoiceIntentTier = "fast_tier1" | "quick_tier2" | "agent_tier3";

export interface OrbisFastIntent {
  readonly kind: OrbisFastIntentKind;
  readonly arg: string;
}

export type OrbisVoiceWorkflowIntent =
  | { readonly kind: "run_workflow"; readonly query: string }
  | {
      readonly kind: "whatsapp_bot_mode";
      readonly action: "pause" | "resume" | "away";
      readonly durationMinutes?: number;
    };

export interface DecodedTurnAudioFrame {
  readonly turnId: number;
  readonly payload: Uint8Array;
}

export interface StripOrbisWakeWordResult {
  readonly matched: boolean;
  readonly remainder: string;
}

export interface MatchOrbisWakeWordResult {
  readonly matched: boolean;
  readonly matchedPhrase: string;
  readonly remainder: string;
  readonly isStandaloneWake: boolean;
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

const CLIPBOARD_INTENT_PATTERN =
  /\b(?:clipboard|klipbord|salin\s+ke\s+clipboard|kirim\s+ke\s+clipboard|copy\s+to\s+clipboard|paste\s+from\s+clipboard)\b/iu;

const RUN_WORKFLOW_INTENT_PATTERN =
  /^(?:(?:tolong|coba|bisa|please)\s+)?(?:jalankan|jalanin|eksekusi|run|trigger|execute|start)\s+(?:(?:the|a)\s+)?(?:workflow|automasi|automation|flow|alur)(?:\s+(?:yang\s+bernama|bernama|named|called))?(?:\s*[:,-]\s*|\s+|$)([\s\S]*)$/iu;
const WHATSAPP_TARGET_PATTERN = /\b(?:whatsapp|wa)\b/iu;
const WHATSAPP_BOT_PATTERN = /\bbot\b/iu;
const WHATSAPP_AWAY_MODE_PATTERN = /\b(?:mode\s+away|away\s+mode|away)\b/iu;
const WHATSAPP_PAUSE_VERB_PATTERN =
  /\b(?:pause|jeda|hentikan|matikan|nonaktifkan|disable|stop|turn\s+off)\b/iu;
const WHATSAPP_RESUME_VERB_PATTERN =
  /\b(?:resume|hidupkan|nyalakan|aktifkan(?:\s+(?:lagi|kembali))?|enable|unpause|start|turn\s+on)\b/iu;
const DURATION_HOUR_PATTERN = /\b(\d+(?:[.,]\d+)?)\s*(?:jam|hours?|hrs?)\b/giu;
const DURATION_MINUTE_PATTERN = /\b(\d+(?:[.,]\d+)?)\s*(?:menit|mnt|minutes?|mins?)\b/giu;

const AGENT_ACTION_PHRASE_PATTERN =
  /\b(?:benerin|perbaiki|fix|debug|cek\s+(?:error|repo|project|git)|git\s+status|jalankan\s+tests?|run\s+tests?|build|commit|push|buat\s+file|bikin\s+file|edit\s+file|ubah\s+kode|refactor|buka\s+browser|cari\s+di\s+web|browse|buka\s+aplikasi|buka\s+app|tutup\s+app|kirim\s+ke\s+(?:whatsapp|telegram)|carikan\s+file|transfer\s+file|suruh\s+agent|kerjain|tolong\s+kerjakan|audit|deploy|pull\s+request|buat\s+pr)\b/iu;

const AGENT_DIRECTIVE_PATTERN =
  /(?:^|\s)(?:\/(?:goal|pipeline|role)|@(?:coder|architect|debugger|reviewer|security))(?=$|[\s,.:;!?])/iu;

const VOICE_APPROVAL_ACCEPT_PHRASES = new Set([
  "ya",
  "iya",
  "yup",
  "yes",
  "ok",
  "oke",
  "okay",
  "lanjut",
  "lanjutkan",
  "setuju",
  "approve",
  "go ahead",
  "proceed",
  "gas",
  "boleh",
  "silakan",
]);

const VOICE_APPROVAL_DECLINE_PHRASES = new Set([
  "tidak",
  "nggak",
  "gak",
  "ga",
  "jangan",
  "batal",
  "batalkan",
  "tolak",
  "no",
  "nope",
  "cancel",
  "deny",
  "decline",
  "reject",
  "stop",
  "berhenti",
]);

const VOICE_APPROVAL_POLITE_PARTICLES = new Set([
  "please",
  "thanks",
  "thank",
  "you",
  "terima",
  "kasih",
  "makasih",
  "dong",
  "deh",
  "aja",
  "orbis",
]);

const MAX_APPROVAL_DECISION_WORDS = 5;

const WAKE_GREETING_PREFIXES = [
  "hey",
  "hai",
  "halo",
  "hello",
  "ok",
  "oke",
  "okay",
  "hi",
  "he",
  "oi",
  "eh",
] as const;

const WAKE_ROOT_ALLOWLIST = [
  "orbis",
  "orvis",
  "orbi",
  "orbits",
  "orbes",
  "or bis",
  "orb is",
] as const;

const LEADING_WAKE_FILLER_PATTERN = /^(?:eh|um|uh|nah|hm|hmm)[\s,]+/iu;

const BUILTIN_WAKE_WORDS: ReadonlyArray<string> = [
  ...WAKE_ROOT_ALLOWLIST,
  ...WAKE_GREETING_PREFIXES.flatMap((prefix) =>
    WAKE_ROOT_ALLOWLIST.map((root) => `${prefix} ${root}`),
  ),
];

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

export function matchOrbisWakeWord(
  text: string,
  customWakeWord?: string,
): MatchOrbisWakeWordResult {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return {
      matched: false,
      matchedPhrase: "",
      remainder: "",
      isStandaloneWake: false,
    };
  }

  const candidateText = trimmed.replace(LEADING_WAKE_FILLER_PATTERN, "").trim();
  if (candidateText.length === 0) {
    return {
      matched: false,
      matchedPhrase: "",
      remainder: "",
      isStandaloneWake: false,
    };
  }

  const custom = customWakeWord?.trim() ?? "";
  const candidates: Array<string> = [...BUILTIN_WAKE_WORDS];
  if (custom.length > 0) {
    candidates.push(custom);
  }

  // Sort longest first so multi-word triggers ("hey orbis", custom phrases) win over bare roots.
  const uniqueSorted = [...new Set(candidates.map((item) => item.toLowerCase()))].sort(
    (a, b) => b.length - a.length,
  );

  for (const phrase of uniqueSorted) {
    const flexPattern = phrase
      .split(/\s+/u)
      .map((part) => escapeRegex(part))
      .join("[\\s,]+");
    const regex = new RegExp(`^${flexPattern}(?=$|[\\s,.:;!?\\u2014-])`, "iu");
    const match = regex.exec(candidateText);
    if (match !== null) {
      const matchedPhrase = match[0];
      const remainder = candidateText
        .slice(matchedPhrase.length)
        .replace(/^[\s,.:;!?—-]+/u, "")
        .trim();
      return {
        matched: true,
        matchedPhrase,
        remainder,
        isStandaloneWake: remainder.length === 0,
      };
    }
  }

  return {
    matched: false,
    matchedPhrase: "",
    remainder: "",
    isStandaloneWake: false,
  };
}

export function stripOrbisWakeWord(
  text: string,
  customWakeWord?: string,
): StripOrbisWakeWordResult {
  const trimmed = text.trim();
  const match = matchOrbisWakeWord(trimmed, customWakeWord);
  return {
    matched: match.matched,
    remainder: match.matched ? match.remainder : trimmed,
  };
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

function parseOptionalDurationMinutes(text: string): number | undefined {
  let totalMinutes = 0;
  let matched = false;

  for (const match of text.matchAll(DURATION_HOUR_PATTERN)) {
    const raw = match[1]?.replace(",", ".");
    const hours = raw !== undefined ? Number.parseFloat(raw) : Number.NaN;
    if (Number.isFinite(hours)) {
      totalMinutes += hours * 60;
      matched = true;
    }
  }

  for (const match of text.matchAll(DURATION_MINUTE_PATTERN)) {
    const raw = match[1]?.replace(",", ".");
    const minutes = raw !== undefined ? Number.parseFloat(raw) : Number.NaN;
    if (Number.isFinite(minutes)) {
      totalMinutes += minutes;
      matched = true;
    }
  }

  if (!matched) {
    return undefined;
  }

  return Math.max(1, Math.min(1440, Math.round(totalMinutes)));
}

export function parseOrbisVoiceWorkflowIntent(text: string): OrbisVoiceWorkflowIntent | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return null;
  }

  const workflowMatch = RUN_WORKFLOW_INTENT_PATTERN.exec(trimmed);
  if (workflowMatch !== null) {
    const query = (workflowMatch[1] ?? "")
      .trim()
      .replace(/^["'“”‘’]+|["'“”‘’]+$/gu, "")
      .replace(/[.?!,;:]+$/gu, "")
      .replace(/^["'“”‘’]+|["'“”‘’]+$/gu, "")
      .trim();
    return query.length > 0 ? { kind: "run_workflow", query } : null;
  }

  if (!WHATSAPP_TARGET_PATTERN.test(trimmed)) {
    return null;
  }

  if (WHATSAPP_AWAY_MODE_PATTERN.test(trimmed)) {
    if (WHATSAPP_PAUSE_VERB_PATTERN.test(trimmed)) {
      return { kind: "whatsapp_bot_mode", action: "resume" };
    }
    const durationMinutes = parseOptionalDurationMinutes(trimmed);
    return {
      kind: "whatsapp_bot_mode",
      action: "away",
      ...(durationMinutes !== undefined ? { durationMinutes } : {}),
    };
  }

  if (WHATSAPP_BOT_PATTERN.test(trimmed)) {
    if (WHATSAPP_PAUSE_VERB_PATTERN.test(trimmed)) {
      return { kind: "whatsapp_bot_mode", action: "pause" };
    }
    if (WHATSAPP_RESUME_VERB_PATTERN.test(trimmed)) {
      return { kind: "whatsapp_bot_mode", action: "resume" };
    }
  }

  return null;
}

export function classifyVoiceIntentTier(text: string): VoiceIntentTier {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return "quick_tier2";
  }

  if (
    parseOrbisVoiceWorkflowIntent(trimmed) !== null ||
    classifyOrbisFastIntent(trimmed).kind !== "chat" ||
    CLIPBOARD_INTENT_PATTERN.test(trimmed)
  ) {
    return "fast_tier1";
  }

  if (AGENT_ACTION_PHRASE_PATTERN.test(trimmed) || AGENT_DIRECTIVE_PATTERN.test(trimmed)) {
    return "agent_tier3";
  }

  return "quick_tier2";
}

function normalizeVoiceApprovalText(text: string): string {
  return text
    .trim()
    .replace(/^[.,!?;:…"'`~-]+|[.,!?;:…"'`~-]+$/gu, "")
    .replace(/[.,!?;:…]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase();
}

export function parseVoiceApprovalDecision(text: string): "accept" | "decline" | null {
  const normalized = normalizeVoiceApprovalText(text);
  if (normalized.length === 0) {
    return null;
  }

  const words = normalized.split(" ");
  if (words.length > MAX_APPROVAL_DECISION_WORDS) {
    return null;
  }

  if (VOICE_APPROVAL_ACCEPT_PHRASES.has(normalized)) {
    return "accept";
  }
  if (VOICE_APPROVAL_DECLINE_PHRASES.has(normalized)) {
    return "decline";
  }

  let acceptCount = 0;
  let declineCount = 0;
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i]!;
    const bigram = i + 1 < words.length ? `${word} ${words[i + 1]!}` : "";
    if (bigram === "go ahead") {
      acceptCount += 1;
      i += 1;
      continue;
    }
    if (VOICE_APPROVAL_ACCEPT_PHRASES.has(word)) {
      acceptCount += 1;
    } else if (VOICE_APPROVAL_DECLINE_PHRASES.has(word)) {
      declineCount += 1;
    } else if (!VOICE_APPROVAL_POLITE_PARTICLES.has(word)) {
      return null;
    }
  }

  if (acceptCount > 0 && declineCount === 0) {
    return "accept";
  }
  if (declineCount > 0 && acceptCount === 0) {
    return "decline";
  }
  return null;
}

export function isHallucinatedTranscript(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length <= 1) {
    return true;
  }

  if (/[♪♫]/u.test(trimmed)) {
    return true;
  }

  // Strip bracketed/parenthesized Whisper non-speech annotations such as [BLANK_AUDIO] or (music).
  const withoutTags = trimmed.replace(/\[[^\]]*\]|\([^)]*\)/gu, "").trim();
  if (withoutTags.length <= 1) {
    return true;
  }

  return !/[\p{L}\p{N}]/u.test(withoutTags);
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

export const ORBIS_VOICE_MAX_HISTORY_TURNS = 10;

export interface OrbisVoiceHistoryEntry {
  readonly role: "user" | "assistant";
  readonly text: string;
}

const INDONESIAN_LANGUAGE_CUE_PATTERN =
  /\b(?:apa|yang|dan|di|ke|dari|ini|itu|saya|aku|gua|gue|kamu|lo|bisa|mau|tolong|cek|catat|catet|jadwal|tagihan|pengeluaran|pemasukan|rekap|ringkasan|dong|aja|nih|sih|yah|ya|iya|nggak|gak|ga|belum|sudah|udah|hari|besok|sekarang|nanti|kalau|kalo|dengan|untuk|buat|bikin|buka|tutup|kirim|cari|ingat|lanjut|batal|berhenti|terima|kasih|makasih|selamat|pagi|siang|sore|malam|berapa|gimana|bagaimana|kenapa|kapan|mana)\b/iu;

const ENGLISH_LANGUAGE_CUE_PATTERN =
  /\b(?:the|and|for|with|this|that|what|where|when|why|how|can|could|would|should|please|check|show|list|open|close|run|build|fix|debug|create|edit|delete|send|search|find|recall|today|tomorrow|schedule|meeting|calendar|summary|spend|spent|expense|income|bill|bills|alert|alerts|yes|no|stop|cancel|continue|thanks|thank|hello|hey|good|morning|evening|my|your|me|you|we|is|are|was|were|have|has|do|does|did|about|from|into|over)\b/iu;

export function detectMixedOrIndonesianLanguage(text: string): "id" | "en" | "mixed" {
  const trimmed = text.trim();
  if (trimmed.length === 0) return "en";
  const idMatches =
    trimmed.match(new RegExp(INDONESIAN_LANGUAGE_CUE_PATTERN.source, "giu"))?.length ?? 0;
  const enMatches =
    trimmed.match(new RegExp(ENGLISH_LANGUAGE_CUE_PATTERN.source, "giu"))?.length ?? 0;
  if (idMatches > 0 && enMatches > 0) return "mixed";
  if (idMatches > 0) return "id";
  return "en";
}

export function buildOrbisConversationPrompt(
  history: ReadonlyArray<OrbisVoiceHistoryEntry>,
  userText: string,
): string {
  const maxEntries = ORBIS_VOICE_MAX_HISTORY_TURNS * 2;
  const recent = history
    .slice(-maxEntries)
    .map((entry) => ({ role: entry.role, text: entry.text.trim() }))
    .filter((entry) => entry.text.length > 0);

  const historyBlock =
    recent.length > 0
      ? `\n<conversation_history>\n${recent
          .map((entry) => `${entry.role === "user" ? "User" : "Orbis"}: ${entry.text}`)
          .join("\n")}\n</conversation_history>\n`
      : "";

  return `You are Orbis, a concise bilingual (Indonesian & English) voice assistant. Reply directly to the user's message in 1-2 short natural spoken sentences matching the user's language. No markdown, no bullet lists, no code blocks.${historyBlock}
<user_message>
${userText}
</user_message>

Return only a JSON object with a single "transcription" string containing your spoken reply. Do not include Markdown fences or commentary.`;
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
