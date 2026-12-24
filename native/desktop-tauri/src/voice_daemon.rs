use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use futures_util::{SinkExt, StreamExt};
use rodio::{Decoder, OutputStream, Sink, Source};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::{mpsc, Notify};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message;

use crate::backend::BackendManager;
use crate::macos_speech::{NativeSpeechEvent, NativeSpeechSession};

pub const TARGET_SAMPLE_RATE: u32 = 16_000;
pub const PRE_ROLL_SAMPLES: usize = 6_400;
pub const RING_BUFFER_CAPACITY: usize = 48_000;

const CHUNK_SAMPLES: usize = 320;
const CHUNK_DURATION_MS: u64 = 20;
const FIR_TAPS: usize = 63;
const LPF_CUTOFF_HZ: f64 = 7_200.0;
const NOISE_FLOOR_MIN: f32 = 0.002;
const NOISE_FLOOR_MAX: f32 = 0.05;
const MIN_SPEECH_THRESHOLD: f32 = 0.012;
const NOISE_MULTIPLIER: f32 = 2.4;
const NOISE_EMA_ALPHA: f32 = 0.05;
const SPEECH_ONSET_MS: u64 = 120;
const MIN_VOICED_COMMIT_MS: u64 = 240;
const MAX_UTTERANCE_MS: u64 = 12_000;
const STANDBY_SILENCE_COMMIT_MS: u64 = 900;
const ARMED_SILENCE_COMMIT_MS: u64 = 900;
const ARMED_TIMEOUT_MS: u64 = 8_000;
const IDLE_WS_DISCONNECT_SECS: u64 = 120;
const PLAYBACK_DUCK_COOLDOWN_MS: u64 = 350;
const HUD_RMS_THROTTLE_MS: u64 = 66;
const NATIVE_STABILITY_COMMIT_MS: u64 = 900;
const SCREEN_LOCK_CACHE_MS: u64 = 1_500;
const MAX_TOOL_PILLS: usize = 6;
const MAX_UTTERANCE_SAMPLES: usize = 5 * 1024 * 1024;
const WS_AUDIO_FRAME_SAMPLES: usize = 3_200;
const STT_UNAVAILABLE_ERROR: &str =
    "Speech model not ready. Choose a model or add a voice API key in Settings → Voice.";

// ---------------------------------------------------------------------------
// Pure DSP & Helper Primitives
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct AudioRingBuffer {
    buf: Vec<i16>,
    capacity: usize,
    write_pos: usize,
    len: usize,
}

impl AudioRingBuffer {
    pub fn new(capacity: usize) -> Self {
        Self {
            buf: vec![0; capacity],
            capacity,
            write_pos: 0,
            len: 0,
        }
    }

    pub fn push_samples(&mut self, samples: &[i16]) {
        if self.capacity == 0 || samples.is_empty() {
            return;
        }
        if samples.len() >= self.capacity {
            let tail = &samples[samples.len() - self.capacity..];
            self.buf.copy_from_slice(tail);
            self.write_pos = 0;
            self.len = self.capacity;
            return;
        }

        let first = (self.capacity - self.write_pos).min(samples.len());
        self.buf[self.write_pos..self.write_pos + first].copy_from_slice(&samples[..first]);
        let remaining = samples.len() - first;
        if remaining > 0 {
            self.buf[..remaining].copy_from_slice(&samples[first..]);
        }
        self.write_pos = (self.write_pos + samples.len()) % self.capacity;
        self.len = (self.len + samples.len()).min(self.capacity);
    }

    pub fn drain_pre_roll(&self, count: usize) -> Vec<i16> {
        let n = count.min(self.len);
        if n == 0 || self.capacity == 0 {
            return Vec::new();
        }
        let start = (self.write_pos + self.capacity - n) % self.capacity;
        let mut out = Vec::with_capacity(n);
        if start + n <= self.capacity {
            out.extend_from_slice(&self.buf[start..start + n]);
        } else {
            let first = self.capacity - start;
            out.extend_from_slice(&self.buf[start..]);
            out.extend_from_slice(&self.buf[..n - first]);
        }
        out
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn len(&self) -> usize {
        self.len
    }

    pub fn is_empty(&self) -> bool {
        self.len == 0
    }

    pub fn clear(&mut self) {
        self.write_pos = 0;
        self.len = 0;
    }
}

pub fn perceptual_rms(raw_rms: f32) -> f32 {
    if !raw_rms.is_finite() {
        return 0.0;
    }
    (raw_rms.max(0.0) * 5.0).sqrt().clamp(0.0, 1.0)
}

#[derive(Debug, Clone)]
pub struct LinearResampler {
    channels: usize,
    step: f64,
    rel_pos: f64,
    prev_mono: f32,
    initialized: bool,
    lpf_enabled: bool,
    lpf_coeffs: [f32; FIR_TAPS],
    lpf_history: [f32; FIR_TAPS],
    lpf_pos: usize,
}

impl LinearResampler {
    pub fn new(input_sample_rate: u32, channels: u16) -> Self {
        let rate = input_sample_rate.max(1);
        let ch = channels.max(1) as usize;
        let lpf_enabled = rate > TARGET_SAMPLE_RATE;
        let mut lpf_coeffs = [0.0f32; FIR_TAPS];
        if lpf_enabled {
            let cutoff = LPF_CUTOFF_HZ / f64::from(rate);
            let middle = (FIR_TAPS - 1) as f64 / 2.0;
            let mut raw = [0.0f64; FIR_TAPS];
            let mut sum = 0.0f64;
            for (i, slot) in raw.iter_mut().enumerate() {
                let x = i as f64 - middle;
                let sinc = if x == 0.0 {
                    2.0 * cutoff
                } else {
                    (2.0 * std::f64::consts::PI * cutoff * x).sin() / (std::f64::consts::PI * x)
                };
                let window = 0.54 - 0.46 * (std::f64::consts::PI * i as f64 / middle).cos();
                let coeff = sinc * window;
                *slot = coeff;
                sum += coeff;
            }
            for (dst, src) in lpf_coeffs.iter_mut().zip(raw.iter()) {
                *dst = (*src / sum) as f32;
            }
        }
        Self {
            channels: ch,
            step: rate as f64 / TARGET_SAMPLE_RATE as f64,
            rel_pos: 1.0,
            prev_mono: 0.0,
            initialized: false,
            lpf_enabled,
            lpf_coeffs,
            lpf_history: [0.0; FIR_TAPS],
            lpf_pos: 0,
        }
    }

    #[inline]
    fn push_mono_sample(&mut self, mono: f32, out: &mut Vec<i16>) {
        let sample = if self.lpf_enabled {
            self.lpf_history[self.lpf_pos] = mono;
            let mut filtered = 0.0f32;
            for tap in 0..FIR_TAPS {
                let idx = (self.lpf_pos + FIR_TAPS - tap) % FIR_TAPS;
                filtered += self.lpf_history[idx] * self.lpf_coeffs[tap];
            }
            self.lpf_pos = (self.lpf_pos + 1) % FIR_TAPS;
            filtered
        } else {
            mono
        };

        if !self.initialized {
            self.prev_mono = sample;
            self.initialized = true;
            self.rel_pos = 1.0;
        }
        while self.rel_pos <= 1.0 {
            let t = self.rel_pos as f32;
            let interp = self.prev_mono + (sample - self.prev_mono) * t;
            let clamped = interp.clamp(-1.0, 1.0);
            out.push((clamped * 32767.0).round() as i16);
            self.rel_pos += self.step;
        }
        self.rel_pos -= 1.0;
        self.prev_mono = sample;
    }

    pub fn push_f32(&mut self, interleaved: &[f32], out: &mut Vec<i16>) {
        if interleaved.is_empty() {
            return;
        }
        let inv_ch = 1.0 / (self.channels as f32);
        for frame in interleaved.chunks_exact(self.channels) {
            let mono = if self.channels == 1 {
                frame[0]
            } else {
                frame.iter().copied().sum::<f32>() * inv_ch
            };
            self.push_mono_sample(mono, out);
        }
    }

    pub fn push_i16(&mut self, interleaved: &[i16], out: &mut Vec<i16>) {
        if interleaved.is_empty() {
            return;
        }
        let inv_ch = 1.0 / (self.channels as f32);
        for frame in interleaved.chunks_exact(self.channels) {
            let mono = if self.channels == 1 {
                frame[0] as f32 / 32768.0
            } else {
                let sum: f32 = frame.iter().map(|&s| s as f32 / 32768.0).sum();
                sum * inv_ch
            };
            self.push_mono_sample(mono, out);
        }
    }

    pub fn push_u16(&mut self, interleaved: &[u16], out: &mut Vec<i16>) {
        if interleaved.is_empty() {
            return;
        }
        let inv_ch = 1.0 / (self.channels as f32);
        for frame in interleaved.chunks_exact(self.channels) {
            let mono = if self.channels == 1 {
                (frame[0] as f32 - 32768.0) / 32768.0
            } else {
                let sum: f32 = frame
                    .iter()
                    .map(|&s| (s as f32 - 32768.0) / 32768.0)
                    .sum();
                sum * inv_ch
            };
            self.push_mono_sample(mono, out);
        }
    }

    pub fn compute_rms_i16(samples: &[i16]) -> f32 {
        if samples.is_empty() {
            return 0.0;
        }
        let sum_sq: f64 = samples
            .iter()
            .map(|&s| {
                let norm = (s as f64) / 32768.0;
                norm * norm
            })
            .sum();
        (sum_sq / samples.len() as f64).sqrt() as f32
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommitReason {
    Silence,
    MaxDuration,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum VadEvent {
    SpeechStarted,
    SpeechFrame(f32),
    Commit { reason: CommitReason },
    Discard,
}

#[derive(Debug, Clone)]
pub struct AdaptiveVad {
    noise_floor: f32,
    silence_commit_ms: u64,
    in_speech: bool,
    onset_ms: u64,
    silence_ms: u64,
    utterance_ms: u64,
    voiced_ms: u64,
}

impl Default for AdaptiveVad {
    fn default() -> Self {
        Self::new(STANDBY_SILENCE_COMMIT_MS)
    }
}

impl AdaptiveVad {
    pub fn new(silence_commit_ms: u64) -> Self {
        Self {
            noise_floor: NOISE_FLOOR_MIN,
            silence_commit_ms,
            in_speech: false,
            onset_ms: 0,
            silence_ms: 0,
            utterance_ms: 0,
            voiced_ms: 0,
        }
    }

    pub fn reset(&mut self) {
        self.in_speech = false;
        self.onset_ms = 0;
        self.silence_ms = 0;
        self.utterance_ms = 0;
        self.voiced_ms = 0;
    }

    pub fn set_silence_commit_ms(&mut self, ms: u64) {
        self.silence_commit_ms = ms;
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn noise_floor(&self) -> f32 {
        self.noise_floor
    }

    pub fn speech_threshold(&self) -> f32 {
        (self.noise_floor * NOISE_MULTIPLIER).max(MIN_SPEECH_THRESHOLD)
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn is_in_speech(&self) -> bool {
        self.in_speech
    }

    pub fn process_frame(&mut self, rms: f32, frame_ms: u64) -> Option<VadEvent> {
        let rms = if rms.is_finite() { rms.max(0.0) } else { 0.0 };
        let threshold = self.speech_threshold();

        if !self.in_speech {
            if rms >= threshold {
                self.onset_ms = self.onset_ms.saturating_add(frame_ms);
                if self.onset_ms >= SPEECH_ONSET_MS {
                    self.in_speech = true;
                    self.utterance_ms = self.onset_ms;
                    self.voiced_ms = self.onset_ms;
                    self.onset_ms = 0;
                    self.silence_ms = 0;
                    return Some(VadEvent::SpeechStarted);
                }
                return None;
            }
            self.onset_ms = 0;
            let updated = self.noise_floor * (1.0 - NOISE_EMA_ALPHA) + rms * NOISE_EMA_ALPHA;
            self.noise_floor = updated.clamp(NOISE_FLOOR_MIN, NOISE_FLOOR_MAX);
            return None;
        }

        self.utterance_ms = self.utterance_ms.saturating_add(frame_ms);
        if rms >= threshold {
            self.silence_ms = 0;
            self.voiced_ms = self.voiced_ms.saturating_add(frame_ms);
        } else {
            self.silence_ms = self.silence_ms.saturating_add(frame_ms);
        }

        if self.utterance_ms >= MAX_UTTERANCE_MS {
            let voiced_ms = self.voiced_ms;
            self.reset();
            return if voiced_ms < MIN_VOICED_COMMIT_MS {
                Some(VadEvent::Discard)
            } else {
                Some(VadEvent::Commit {
                    reason: CommitReason::MaxDuration,
                })
            };
        }

        if rms < threshold && self.silence_ms >= self.silence_commit_ms {
            let voiced_ms = self.voiced_ms;
            self.reset();
            if voiced_ms < MIN_VOICED_COMMIT_MS {
                Some(VadEvent::Discard)
            } else {
                Some(VadEvent::Commit {
                    reason: CommitReason::Silence,
                })
            }
        } else {
            Some(VadEvent::SpeechFrame(rms))
        }
    }
}

/// Synthesizes a 120ms two-tone ascending chime (587.33 Hz -> 880.0 Hz)
/// at 24 kHz mono 16-bit PCM WAV with a smooth Hann envelope (~15% peak amplitude).
pub fn synthesize_wake_chime_wav() -> Vec<u8> {
    const SAMPLE_RATE: u32 = 24_000;
    const TOTAL_SAMPLES: usize = 2_880; // 120ms @ 24kHz
    const HALF_SAMPLES: usize = TOTAL_SAMPLES / 2; // 60ms per tone
    const PEAK: f32 = 0.15 * 32767.0;

    let data_bytes = (TOTAL_SAMPLES * 2) as u32;
    let riff_size = 36 + data_bytes;

    let mut out = Vec::with_capacity(44 + data_bytes as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_size.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes()); // PCM chunk size
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM format
    out.extend_from_slice(&1u16.to_le_bytes()); // mono
    out.extend_from_slice(&SAMPLE_RATE.to_le_bytes());
    out.extend_from_slice(&(SAMPLE_RATE * 2).to_le_bytes()); // byte rate
    out.extend_from_slice(&2u16.to_le_bytes()); // block align
    out.extend_from_slice(&16u16.to_le_bytes()); // bits per sample
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());

    for i in 0..TOTAL_SAMPLES {
        let (freq, local_idx) = if i < HALF_SAMPLES {
            (587.33_f32, i)
        } else {
            (880.0_f32, i - HALF_SAMPLES)
        };
        let phase_t = local_idx as f32 / SAMPLE_RATE as f32;
        let hann = 0.5
            * (1.0 - (2.0 * std::f32::consts::PI * local_idx as f32 / (HALF_SAMPLES as f32 - 1.0)).cos());
        let sample = (2.0 * std::f32::consts::PI * freq * phase_t).sin() * hann * PEAK;
        let pcm = sample.round().clamp(i16::MIN as f32, i16::MAX as f32) as i16;
        out.extend_from_slice(&pcm.to_le_bytes());
    }

    out
}

pub fn pcm16_to_le_bytes(samples: &[i16]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(samples.len() * 2);
    for &sample in samples {
        bytes.extend_from_slice(&sample.to_le_bytes());
    }
    bytes
}

pub fn decode_turn_audio_frame(bytes: &[u8]) -> Option<(u32, &[u8])> {
    if bytes.len() < 4 {
        return None;
    }
    let turn_id = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    Some((turn_id, &bytes[4..]))
}

pub fn contains_orbis_wake(text: &str) -> Option<(String, String)> {
    let mut tokens: Vec<(usize, usize, String)> = Vec::new();
    let mut word_start: Option<usize> = None;
    let mut word_buf = String::new();

    for (idx, ch) in text.char_indices() {
        if ch.is_alphanumeric() {
            if word_start.is_none() {
                word_start = Some(idx);
            }
            for lc in ch.to_lowercase() {
                word_buf.push(lc);
            }
        } else if let Some(start) = word_start.take() {
            tokens.push((start, idx, std::mem::take(&mut word_buf)));
        }
    }
    if let Some(start) = word_start {
        tokens.push((start, text.len(), word_buf));
    }

    let is_greeting = |tok: &str| {
        matches!(
            tok,
            "hey" | "hai" | "halo" | "hello" | "ok" | "oke" | "okay" | "hi"
        )
    };
    let is_direct_wake = |tok: &str| {
        matches!(
            tok,
            "orbis" | "orbiz" | "orvis" | "orbes" | "orbies" | "arbis"
        )
    };
    let is_prefixed_two_word = |a: &str, b: &str| {
        matches!(
            (a, b),
            ("or", "base") | ("or", "this") | ("for", "this")
        )
    };

    let mut matched_span: Option<(usize, usize)> = None;
    for i in 0..tokens.len() {
        if is_greeting(&tokens[i].2) {
            if i + 2 < tokens.len()
                && is_prefixed_two_word(&tokens[i + 1].2, &tokens[i + 2].2)
            {
                matched_span = Some((tokens[i].0, tokens[i + 2].1));
                break;
            }
            if i + 1 < tokens.len() && is_direct_wake(&tokens[i + 1].2) {
                matched_span = Some((tokens[i].0, tokens[i + 1].1));
                break;
            }
        }
        if is_direct_wake(&tokens[i].2) {
            matched_span = Some((tokens[i].0, tokens[i].1));
            break;
        }
    }

    let (start, end) = matched_span?;
    let matched_phrase = text[start..end].trim().to_string();
    let remainder = text[end..]
        .trim_start_matches(|c: char| {
            c.is_whitespace() || matches!(c, ',' | '.' | '!' | '?' | ':' | ';' | '-' | '—')
        })
        .trim_end()
        .to_string();
    Some((matched_phrase, remainder))
}

pub fn is_voice_barge_in_transcript(text: &str) -> bool {
    if contains_orbis_wake(text).is_some() {
        return true;
    }
    let mut word_count = 0usize;
    let mut word = String::new();
    let mut has_cue = false;
    let is_cue = |w: &str| {
        matches!(
            w,
            "stop"
                | "berhenti"
                | "tunggu"
                | "wait"
                | "cancel"
                | "batal"
                | "diam"
                | "pause"
                | "quiet"
                | "orbis"
                | "orbiz"
                | "orvis"
                | "orbes"
                | "orbies"
                | "arbis"
        )
    };
    for ch in text.chars() {
        if ch.is_alphanumeric() {
            for lc in ch.to_lowercase() {
                word.push(lc);
            }
        } else if !word.is_empty() {
            word_count += 1;
            if is_cue(&word) {
                has_cue = true;
            }
            word.clear();
        }
    }
    if !word.is_empty() {
        word_count += 1;
        if is_cue(&word) {
            has_cue = true;
        }
    }
    word_count >= 2 || has_cue
}

// ---------------------------------------------------------------------------
// HUD & Daemon State Types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VoiceHudToolPill {
    pub label: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HudApprovalPrompt {
    pub request_id: String,
    pub summary: String,
    pub risk: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HudActiveThread {
    pub project_id: String,
    pub thread_id: String,
    pub project_title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VoiceHudSnapshot {
    pub visible: bool,
    pub phase: String,
    pub rms_level: f32,
    pub user_subtitle: String,
    pub interim_subtitle: String,
    pub assistant_subtitle: String,
    pub tool_pills: Vec<VoiceHudToolPill>,
    pub follow_up_remaining_ms: u64,
    pub muted: bool,
    pub error_message: Option<String>,
    pub pending_approval: Option<HudApprovalPrompt>,
    pub active_thread: Option<HudActiveThread>,
}

impl VoiceHudSnapshot {
    pub fn hidden(phase: &str, muted: bool) -> Self {
        Self {
            visible: false,
            phase: phase.to_string(),
            rms_level: 0.0,
            user_subtitle: String::new(),
            interim_subtitle: String::new(),
            assistant_subtitle: String::new(),
            tool_pills: Vec::new(),
            follow_up_remaining_ms: 0,
            muted,
            error_message: None,
            pending_approval: None,
            active_thread: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DaemonPhase {
    Off,
    Standby,
    Armed,
    Capturing,
    Thinking,
    Speaking,
    FollowUp,
    Muted,
    Error,
}

impl DaemonPhase {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Standby => "standby",
            Self::Armed => "armed",
            Self::Capturing => "capturing",
            Self::Thinking => "thinking",
            Self::Speaking => "speaking",
            Self::FollowUp => "follow_up",
            Self::Muted => "muted",
            Self::Error => "error",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StateEffect {
    PlayChime,
    StopPlayback,
    OpenOrb(&'static str),
    SendBargeIn(u32),
    SetVadSilenceCommitMs(u64),
    ResetVad,
    SwitchSpeechMode { standby: bool },
    NotifyStateChanged,
    NotifyHudChanged,
}

#[derive(Debug, Clone)]
pub struct DaemonStateMachine {
    phase: DaemonPhase,
    active_turn_id: u32,
    background_reaction: String,
    follow_up_seconds: u32,
    muted: bool,
    next_utterance_require_wake_word: bool,
    user_subtitle: String,
    interim_subtitle: String,
    assistant_subtitle: String,
    tool_pills: Vec<VoiceHudToolPill>,
    follow_up_total_ms: u64,
    follow_up_remaining_ms: u64,
    armed_started_at: Option<Instant>,
    follow_up_started_at: Option<Instant>,
    pending_follow_up_ms: Option<u64>,
    turn_done_received: bool,
    error_message: Option<String>,
    error_visible: bool,
    pending_approval: Option<HudApprovalPrompt>,
    active_thread: Option<HudActiveThread>,
}

impl DaemonStateMachine {
    pub fn new(background_reaction: String, follow_up_seconds: u32) -> Self {
        Self {
            phase: DaemonPhase::Standby,
            active_turn_id: 0,
            background_reaction,
            follow_up_seconds,
            muted: false,
            next_utterance_require_wake_word: true,
            user_subtitle: String::new(),
            interim_subtitle: String::new(),
            assistant_subtitle: String::new(),
            tool_pills: Vec::new(),
            follow_up_total_ms: 0,
            follow_up_remaining_ms: 0,
            armed_started_at: None,
            follow_up_started_at: None,
            pending_follow_up_ms: None,
            turn_done_received: false,
            error_message: None,
            error_visible: false,
            pending_approval: None,
            active_thread: None,
        }
    }

    pub fn phase(&self) -> DaemonPhase {
        self.phase
    }

    pub fn active_turn_id(&self) -> u32 {
        self.active_turn_id
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn next_utterance_require_wake_word(&self) -> bool {
        self.next_utterance_require_wake_word
    }

    pub fn is_muted(&self) -> bool {
        self.muted
    }

    pub fn error_message(&self) -> Option<String> {
        self.error_message.clone()
    }

    pub fn set_preferences(&mut self, background_reaction: String, follow_up_seconds: u32) {
        self.background_reaction = background_reaction;
        self.follow_up_seconds = follow_up_seconds;
    }

    pub fn snapshot(&self, rms_level: f32) -> VoiceHudSnapshot {
        let visible = match self.phase {
            DaemonPhase::Armed
            | DaemonPhase::Capturing
            | DaemonPhase::Thinking
            | DaemonPhase::Speaking
            | DaemonPhase::FollowUp => true,
            DaemonPhase::Error => self.error_visible,
            DaemonPhase::Off | DaemonPhase::Standby | DaemonPhase::Muted => false,
        };
        if !visible {
            return VoiceHudSnapshot::hidden(self.phase.as_str(), self.muted);
        }
        VoiceHudSnapshot {
            visible: true,
            phase: self.phase.as_str().to_string(),
            rms_level: if rms_level.is_finite() {
                rms_level.clamp(0.0, 1.0)
            } else {
                0.0
            },
            user_subtitle: self.user_subtitle.clone(),
            interim_subtitle: self.interim_subtitle.clone(),
            assistant_subtitle: self.assistant_subtitle.clone(),
            tool_pills: self.tool_pills.clone(),
            follow_up_remaining_ms: self.follow_up_remaining_ms,
            muted: self.muted,
            error_message: self.error_message.clone(),
            pending_approval: self.pending_approval.clone(),
            active_thread: self.active_thread.clone(),
        }
    }

    fn enter_standby(&mut self) -> Vec<StateEffect> {
        self.phase = if self.muted {
            DaemonPhase::Muted
        } else {
            DaemonPhase::Standby
        };
        self.next_utterance_require_wake_word = true;
        self.armed_started_at = None;
        self.follow_up_started_at = None;
        self.follow_up_total_ms = 0;
        self.follow_up_remaining_ms = 0;
        self.pending_follow_up_ms = None;
        self.turn_done_received = false;
        self.user_subtitle.clear();
        self.interim_subtitle.clear();
        self.assistant_subtitle.clear();
        self.tool_pills.clear();
        self.error_message = None;
        self.error_visible = false;
        self.pending_approval = None;
        self.active_thread = None;
        vec![
            StateEffect::SetVadSilenceCommitMs(STANDBY_SILENCE_COMMIT_MS),
            StateEffect::SwitchSpeechMode { standby: true },
            StateEffect::NotifyStateChanged,
            StateEffect::NotifyHudChanged,
        ]
    }

    fn enter_armed(&mut self, now: Instant, open_orb_on_wake: bool) -> Vec<StateEffect> {
        self.phase = DaemonPhase::Armed;
        self.muted = false;
        self.next_utterance_require_wake_word = false;
        self.armed_started_at = Some(now);
        self.follow_up_started_at = None;
        self.follow_up_total_ms = 0;
        self.follow_up_remaining_ms = 0;
        self.pending_follow_up_ms = None;
        self.turn_done_received = false;
        self.user_subtitle.clear();
        self.interim_subtitle.clear();
        self.assistant_subtitle.clear();
        self.tool_pills.clear();
        self.error_message = None;
        self.error_visible = false;
        self.pending_approval = None;
        self.active_thread = None;

        let mut effects = vec![
            StateEffect::StopPlayback,
            StateEffect::PlayChime,
            StateEffect::SetVadSilenceCommitMs(ARMED_SILENCE_COMMIT_MS),
            StateEffect::ResetVad,
            StateEffect::SwitchSpeechMode { standby: false },
            StateEffect::NotifyStateChanged,
            StateEffect::NotifyHudChanged,
        ];
        if open_orb_on_wake && self.background_reaction == "open-orb" {
            effects.push(StateEffect::OpenOrb("wake-word"));
        }
        effects
    }

    fn enter_follow_up(&mut self, duration_ms: u64, now: Instant) -> Vec<StateEffect> {
        self.phase = DaemonPhase::FollowUp;
        self.next_utterance_require_wake_word = false;
        self.armed_started_at = None;
        self.follow_up_started_at = Some(now);
        self.follow_up_total_ms = duration_ms;
        self.follow_up_remaining_ms = duration_ms;
        self.pending_follow_up_ms = None;
        self.turn_done_received = false;
        self.interim_subtitle.clear();
        vec![
            StateEffect::SetVadSilenceCommitMs(ARMED_SILENCE_COMMIT_MS),
            StateEffect::SwitchSpeechMode { standby: false },
            StateEffect::NotifyStateChanged,
            StateEffect::NotifyHudChanged,
        ]
    }

    pub fn set_muted(&mut self, muted: bool) -> Vec<StateEffect> {
        if self.muted == muted {
            return Vec::new();
        }
        self.muted = muted;
        if muted {
            self.active_turn_id = self.active_turn_id.saturating_add(1);
            let mut effects = vec![StateEffect::StopPlayback, StateEffect::ResetVad];
            effects.extend(self.enter_standby());
            effects
        } else {
            self.error_message = None;
            self.enter_standby()
        }
    }

    pub fn set_error(&mut self, message: Option<String>) -> Vec<StateEffect> {
        match message {
            Some(msg) => {
                let was_user_active = matches!(
                    self.phase,
                    DaemonPhase::Armed
                        | DaemonPhase::Capturing
                        | DaemonPhase::Thinking
                        | DaemonPhase::Speaking
                        | DaemonPhase::FollowUp
                );
                self.error_visible = match self.phase {
                    DaemonPhase::Error => self.error_visible,
                    _ => was_user_active,
                };
                self.phase = DaemonPhase::Error;
                self.error_message = Some(msg);
                vec![
                    StateEffect::StopPlayback,
                    StateEffect::NotifyStateChanged,
                    StateEffect::NotifyHudChanged,
                ]
            }
            None => {
                self.error_visible = false;
                self.error_message = None;
                if self.phase == DaemonPhase::Error {
                    self.enter_standby()
                } else {
                    vec![StateEffect::NotifyHudChanged]
                }
            }
        }
    }

    pub fn on_arm_now(&mut self, now: Instant) -> Vec<StateEffect> {
        self.active_turn_id = self.active_turn_id.saturating_add(1);
        self.enter_armed(now, false)
    }

    pub fn on_native_wake_matched(&mut self, now: Instant) -> Vec<StateEffect> {
        self.active_turn_id = self.active_turn_id.saturating_add(1);
        self.enter_armed(now, true)
    }

    pub fn set_interim_subtitle(&mut self, text: String) -> Vec<StateEffect> {
        if self.interim_subtitle == text {
            return Vec::new();
        }
        self.interim_subtitle = text;
        vec![StateEffect::NotifyHudChanged]
    }

    pub fn set_user_subtitle(&mut self, text: String) {
        self.user_subtitle = text;
        self.interim_subtitle.clear();
    }

    pub fn take_pending_approval_id(&mut self) -> Option<String> {
        self.pending_approval.take().map(|p| p.request_id)
    }

    pub fn on_speech_started(&mut self) -> Vec<StateEffect> {
        if matches!(self.phase, DaemonPhase::Armed | DaemonPhase::FollowUp) {
            self.phase = DaemonPhase::Capturing;
            self.armed_started_at = None;
            self.follow_up_started_at = None;
            self.follow_up_remaining_ms = 0;
            vec![
                StateEffect::NotifyStateChanged,
                StateEffect::NotifyHudChanged,
            ]
        } else {
            Vec::new()
        }
    }

    pub fn on_utterance_discarded(&mut self, now: Instant) -> Vec<StateEffect> {
        if self.phase != DaemonPhase::Capturing {
            return Vec::new();
        }
        if self.follow_up_total_ms > 0 {
            self.phase = DaemonPhase::FollowUp;
            self.follow_up_started_at = Some(now);
            self.follow_up_remaining_ms = self.follow_up_total_ms;
        } else {
            self.phase = DaemonPhase::Armed;
            self.armed_started_at = Some(now);
        }
        vec![
            StateEffect::NotifyStateChanged,
            StateEffect::NotifyHudChanged,
        ]
    }

    pub fn on_utterance_committed(&mut self) -> (u32, bool, Vec<StateEffect>) {
        self.active_turn_id = self.active_turn_id.saturating_add(1);
        let turn_id = self.active_turn_id;
        let require_wake_word = self.next_utterance_require_wake_word;
        self.pending_follow_up_ms = None;
        self.turn_done_received = false;

        let effects = if !require_wake_word {
            self.phase = DaemonPhase::Thinking;
            self.armed_started_at = None;
            self.follow_up_started_at = None;
            self.follow_up_remaining_ms = 0;
            self.assistant_subtitle.clear();
            self.tool_pills.clear();
            vec![
                StateEffect::NotifyStateChanged,
                StateEffect::NotifyHudChanged,
            ]
        } else {
            Vec::new()
        };

        (turn_id, require_wake_word, effects)
    }

    pub fn on_wake_miss(&mut self, turn_id: u32) -> Vec<StateEffect> {
        if turn_id != self.active_turn_id {
            return Vec::new();
        }
        let changed = self.phase != DaemonPhase::Standby && !self.muted;
        self.phase = if self.muted {
            DaemonPhase::Muted
        } else {
            DaemonPhase::Standby
        };
        self.next_utterance_require_wake_word = true;
        self.armed_started_at = None;
        self.follow_up_started_at = None;
        self.follow_up_remaining_ms = 0;
        self.pending_follow_up_ms = None;
        self.turn_done_received = false;
        if changed {
            vec![
                StateEffect::SetVadSilenceCommitMs(STANDBY_SILENCE_COMMIT_MS),
                StateEffect::NotifyStateChanged,
                StateEffect::NotifyHudChanged,
            ]
        } else {
            Vec::new()
        }
    }

    pub fn on_wake_ack(&mut self, turn_id: u32, now: Instant) -> Vec<StateEffect> {
        if turn_id != self.active_turn_id || self.muted {
            return Vec::new();
        }
        self.enter_armed(now, true)
    }

    pub fn on_user_transcript(&mut self, turn_id: u32, text: String) -> Vec<StateEffect> {
        if turn_id < self.active_turn_id || self.muted {
            return Vec::new();
        }
        if turn_id > self.active_turn_id {
            self.active_turn_id = turn_id;
        }
        let was_standby = self.phase == DaemonPhase::Standby;
        self.next_utterance_require_wake_word = false;
        self.user_subtitle = text;
        self.interim_subtitle.clear();
        self.assistant_subtitle.clear();
        self.tool_pills.clear();
        self.pending_approval = None;
        self.error_message = None;

        let mut effects = Vec::new();
        if matches!(
            self.phase,
            DaemonPhase::Standby
                | DaemonPhase::Armed
                | DaemonPhase::Capturing
                | DaemonPhase::FollowUp
        ) {
            self.phase = DaemonPhase::Thinking;
            self.armed_started_at = None;
            self.follow_up_started_at = None;
            self.follow_up_remaining_ms = 0;
            if was_standby && self.background_reaction == "open-orb" {
                effects.push(StateEffect::OpenOrb("wake-word"));
            }
            effects.push(StateEffect::NotifyStateChanged);
        }
        effects.push(StateEffect::NotifyHudChanged);
        effects
    }

    pub fn on_tool_pill(&mut self, turn_id: u32, label: String, status: String) -> Vec<StateEffect> {
        if turn_id < self.active_turn_id || self.muted {
            return Vec::new();
        }
        let mut effects = Vec::new();
        if self.phase == DaemonPhase::Standby {
            self.phase = DaemonPhase::Thinking;
            if self.background_reaction == "open-orb" {
                effects.push(StateEffect::OpenOrb("wake-word"));
            }
            effects.push(StateEffect::NotifyStateChanged);
        }
        if let Some(existing) = self.tool_pills.iter_mut().find(|p| p.label == label) {
            existing.status = status;
        } else {
            if self.tool_pills.len() >= MAX_TOOL_PILLS {
                self.tool_pills.remove(0);
            }
            self.tool_pills.push(VoiceHudToolPill { label, status });
        }
        effects.push(StateEffect::NotifyHudChanged);
        effects
    }

    pub fn on_assistant_delta(
        &mut self,
        turn_id: u32,
        text: String,
        is_final: bool,
    ) -> Vec<StateEffect> {
        if turn_id < self.active_turn_id || self.muted {
            return Vec::new();
        }
        let mut effects = Vec::new();
        if self.phase == DaemonPhase::Standby {
            self.phase = DaemonPhase::Thinking;
            if self.background_reaction == "open-orb" {
                effects.push(StateEffect::OpenOrb("wake-word"));
            }
            effects.push(StateEffect::NotifyStateChanged);
        }
        if is_final {
            self.assistant_subtitle = text;
        } else {
            self.assistant_subtitle.push_str(&text);
        }
        effects.push(StateEffect::NotifyHudChanged);
        effects
    }

    pub fn on_audio_frame(&mut self, turn_id: u32) -> (bool, Vec<StateEffect>) {
        if turn_id == 0 || turn_id != self.active_turn_id || self.muted {
            return (false, Vec::new());
        }
        let mut effects = Vec::new();
        if self.phase != DaemonPhase::Speaking {
            let was_standby = self.phase == DaemonPhase::Standby;
            self.phase = DaemonPhase::Speaking;
            self.armed_started_at = None;
            self.follow_up_started_at = None;
            self.follow_up_remaining_ms = 0;
            if was_standby && self.background_reaction == "open-orb" {
                effects.push(StateEffect::OpenOrb("wake-word"));
            }
            effects.push(StateEffect::NotifyStateChanged);
            effects.push(StateEffect::NotifyHudChanged);
        }
        (true, effects)
    }

    pub fn on_follow_up_window(
        &mut self,
        turn_id: u32,
        duration_ms: u64,
        is_playing: bool,
        now: Instant,
    ) -> Vec<StateEffect> {
        if turn_id < self.active_turn_id
            || matches!(
                self.phase,
                DaemonPhase::Standby | DaemonPhase::Muted | DaemonPhase::Off
            )
        {
            return Vec::new();
        }
        if is_playing {
            self.pending_follow_up_ms = Some(duration_ms);
            return Vec::new();
        }
        if duration_ms == 0 {
            self.enter_standby()
        } else {
            self.enter_follow_up(duration_ms, now)
        }
    }

    pub fn on_approval_prompt(
        &mut self,
        turn_id: u32,
        request_id: String,
        summary: String,
        risk: String,
        is_playing: bool,
        now: Instant,
    ) -> Vec<StateEffect> {
        if turn_id < self.active_turn_id || self.muted {
            return Vec::new();
        }
        self.pending_approval = Some(HudApprovalPrompt {
            request_id,
            summary,
            risk,
        });
        self.next_utterance_require_wake_word = false;
        let duration_ms = (self.follow_up_seconds.max(6) as u64) * 1000;
        if self.phase != DaemonPhase::Speaking && !is_playing {
            self.enter_follow_up(duration_ms, now)
        } else {
            self.pending_follow_up_ms = Some(duration_ms);
            vec![StateEffect::NotifyHudChanged]
        }
    }

    pub fn on_agent_thread(
        &mut self,
        turn_id: u32,
        project_id: String,
        thread_id: String,
        project_title: String,
    ) -> Vec<StateEffect> {
        if turn_id < self.active_turn_id || self.muted {
            return Vec::new();
        }
        self.active_thread = Some(HudActiveThread {
            project_id,
            thread_id,
            project_title,
        });
        vec![StateEffect::NotifyHudChanged]
    }

    pub fn on_turn_done(
        &mut self,
        turn_id: u32,
        is_playing: bool,
        now: Instant,
    ) -> Vec<StateEffect> {
        if turn_id < self.active_turn_id
            || matches!(
                self.phase,
                DaemonPhase::Standby | DaemonPhase::Muted | DaemonPhase::Off
            )
        {
            return Vec::new();
        }
        self.turn_done_received = true;
        self.pending_approval = None;
        if is_playing {
            return Vec::new();
        }
        if let Some(ms) = self.pending_follow_up_ms.take() {
            if ms > 0 {
                self.enter_follow_up(ms, now)
            } else {
                self.enter_standby()
            }
        } else if self.follow_up_seconds > 0 {
            self.enter_follow_up(self.follow_up_seconds as u64 * 1000, now)
        } else {
            self.enter_standby()
        }
    }

    pub fn on_playback_finished(&mut self, now: Instant) -> Vec<StateEffect> {
        if self.phase != DaemonPhase::Speaking {
            return Vec::new();
        }
        if let Some(ms) = self.pending_follow_up_ms.take() {
            if ms > 0 {
                return self.enter_follow_up(ms, now);
            }
            return self.enter_standby();
        }
        if self.turn_done_received {
            if self.follow_up_seconds > 0 {
                return self.enter_follow_up(self.follow_up_seconds as u64 * 1000, now);
            }
            return self.enter_standby();
        }
        self.phase = DaemonPhase::Thinking;
        vec![StateEffect::NotifyStateChanged, StateEffect::NotifyHudChanged]
    }

    pub fn on_barge_in(&mut self, re_arm: bool, now: Instant) -> Vec<StateEffect> {
        let prev_turn = self.active_turn_id;
        self.active_turn_id = self.active_turn_id.saturating_add(1);
        self.pending_follow_up_ms = None;
        self.turn_done_received = false;
        self.interim_subtitle.clear();
        self.pending_approval = None;

        let mut effects = vec![
            StateEffect::StopPlayback,
            StateEffect::SendBargeIn(prev_turn),
            StateEffect::ResetVad,
        ];
        if re_arm && !self.muted {
            effects.extend(self.enter_armed(now, false));
        } else {
            effects.extend(self.enter_standby());
        }
        effects
    }

    pub fn tick(&mut self, now: Instant) -> Vec<StateEffect> {
        match self.phase {
            DaemonPhase::Armed => {
                if let Some(started) = self.armed_started_at
                    && now.duration_since(started).as_millis() as u64 >= ARMED_TIMEOUT_MS
                {
                    return self.enter_standby();
                }
                Vec::new()
            }
            DaemonPhase::FollowUp => {
                if let Some(started) = self.follow_up_started_at {
                    let elapsed = now.duration_since(started).as_millis() as u64;
                    let remaining = self.follow_up_total_ms.saturating_sub(elapsed);
                    self.follow_up_remaining_ms = remaining;
                    if remaining == 0 {
                        return self.enter_standby();
                    }
                    return vec![StateEffect::NotifyHudChanged];
                }
                Vec::new()
            }
            _ => Vec::new(),
        }
    }
}

// ---------------------------------------------------------------------------
// Live Runtime Handle, Capture Thread, Playback Thread & Loopback WS
// ---------------------------------------------------------------------------

#[derive(Clone)]
pub struct VoiceDaemonConfig {
    pub backend: BackendManager,
    pub state_dir: Option<PathBuf>,
    pub background_reaction: String,
    pub follow_up_seconds: u32,
    pub start_armed: bool,
    pub auto_stop_on_standby: bool,
    pub on_hud_update: Arc<dyn Fn(VoiceHudSnapshot) + Send + Sync>,
    pub on_open_orb: Arc<dyn Fn(&str) + Send + Sync>,
    pub on_state_change: Arc<dyn Fn(DaemonPhase, Option<String>) + Send + Sync>,
    pub is_screen_locked: Arc<dyn Fn() -> bool + Send + Sync>,
}

fn should_auto_stop_on_phase(auto_stop_on_standby: bool, phase: DaemonPhase) -> bool {
    auto_stop_on_standby && phase == DaemonPhase::Standby
}

fn read_configured_voice_language(state_dir: Option<&Path>) -> Option<String> {
    let dir = state_dir?;
    let raw = std::fs::read_to_string(dir.join("settings.json")).ok()?;
    let val: Value = serde_json::from_str(&raw).ok()?;
    val.get("orbisVoice")?
        .get("language")?
        .as_str()
        .map(|s| s.trim().to_ascii_lowercase())
}

struct AudioChunk {
    samples: [i16; CHUNK_SAMPLES],
    rms: f32,
}

enum PlaybackCmd {
    PlayChime,
    PlayAudio(Vec<u8>),
    Stop,
    Shutdown,
}

enum DaemonCmd {
    ArmNow,
    StopOrBargeIn,
    BargeIn,
    DismissHud,
    ApprovalReply { decision: String },
    SetMutedUntil(Option<Instant>),
    UpdatePreferences {
        background_reaction: String,
        follow_up_seconds: u32,
    },
    CaptureError(String),
    Shutdown,
}

struct SharedStatus {
    phase: DaemonPhase,
    error: Option<String>,
    hud: VoiceHudSnapshot,
}

pub struct VoiceDaemonHandle {
    cmd_tx: mpsc::UnboundedSender<DaemonCmd>,
    playback_tx: std::sync::mpsc::Sender<PlaybackCmd>,
    shutdown_flag: Arc<AtomicBool>,
    shared: Arc<Mutex<SharedStatus>>,
    runtime_done_rx: Mutex<Option<std::sync::mpsc::Receiver<()>>>,
    playback_thread: Mutex<Option<std::thread::JoinHandle<()>>>,
}

impl VoiceDaemonHandle {
    pub fn start(config: VoiceDaemonConfig) -> Result<Self, String> {
        let shutdown_flag = Arc::new(AtomicBool::new(false));
        let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
        let (playback_tx, playback_rx) = std::sync::mpsc::channel::<PlaybackCmd>();
        let (runtime_done_tx, runtime_done_rx) = std::sync::mpsc::channel::<()>();

        let is_playing = Arc::new(AtomicBool::new(false));
        let playback_rms_bits = Arc::new(AtomicU32::new(0.0f32.to_bits()));
        let playback_ended_at: Arc<Mutex<Option<Instant>>> = Arc::new(Mutex::new(None));
        let playback_finished_notify = Arc::new(Notify::new());

        let mut state = DaemonStateMachine::new(
            config.background_reaction.clone(),
            config.follow_up_seconds,
        );
        let initial_effects = if config.start_armed {
            state.on_arm_now(Instant::now())
        } else {
            Vec::new()
        };
        let initial_hud = state.snapshot(0.0);
        let shared = Arc::new(Mutex::new(SharedStatus {
            phase: state.phase(),
            error: None,
            hud: initial_hud,
        }));

        let playback_thread = spawn_playback_thread(
            playback_rx,
            Arc::clone(&is_playing),
            Arc::clone(&playback_rms_bits),
            Arc::clone(&playback_ended_at),
            Arc::clone(&playback_finished_notify),
        )?;

        let cached_screen_locked = (config.is_screen_locked)();
        let mut runtime = DaemonRuntime {
            config,
            state,
            vad: AdaptiveVad::default(),
            ring_buffer: AudioRingBuffer::new(RING_BUFFER_CAPACITY),
            pending_ws_audio: Vec::new(),
            in_utterance: false,
            muted_until: None,
            last_rms: 0.0,
            last_hud_emit_at: Instant::now(),
            last_standby_activity: Instant::now(),
            playback_tx: playback_tx.clone(),
            is_playing,
            playback_rms_bits,
            playback_ended_at,
            playback_finished_notify,
            shared: Arc::clone(&shared),
            shutdown_flag: Arc::clone(&shutdown_flag),
            cmd_tx: Some(cmd_tx.clone()),
            active_capture: ActiveCapture::None,
            capture_enabled: true,
            native_failed: false,
            native_wake_prefix_consumed: false,
            pending_dictation: String::new(),
            last_dictation_at: None,
            server_lang_is_id: false,
            cached_screen_locked,
            last_screen_lock_check: Instant::now(),
            runtime_done_tx: Some(runtime_done_tx),
        };
        runtime.reconcile_capture();

        tauri::async_runtime::spawn(runtime.run(cmd_rx, initial_effects));

        Ok(Self {
            cmd_tx,
            playback_tx,
            shutdown_flag,
            shared,
            runtime_done_rx: Mutex::new(Some(runtime_done_rx)),
            playback_thread: Mutex::new(Some(playback_thread)),
        })
    }

    pub fn arm_now(&self) {
        let _ = self.cmd_tx.send(DaemonCmd::ArmNow);
    }

    pub fn stop_or_barge_in(&self) {
        let _ = self.playback_tx.send(PlaybackCmd::Stop);
        let _ = self.cmd_tx.send(DaemonCmd::StopOrBargeIn);
    }

    pub fn barge_in(&self) {
        let _ = self.playback_tx.send(PlaybackCmd::Stop);
        let _ = self.cmd_tx.send(DaemonCmd::BargeIn);
    }

    pub fn dismiss_hud(&self) {
        let _ = self.playback_tx.send(PlaybackCmd::Stop);
        let _ = self.cmd_tx.send(DaemonCmd::DismissHud);
    }

    pub fn send_approval_reply(&self, decision: &str) {
        let _ = self.cmd_tx.send(DaemonCmd::ApprovalReply {
            decision: decision.to_string(),
        });
    }

    pub fn set_muted_until(&self, until: Option<Instant>) {
        let _ = self.cmd_tx.send(DaemonCmd::SetMutedUntil(until));
    }

    pub fn update_preferences(&self, background_reaction: String, follow_up_seconds: u32) {
        let _ = self.cmd_tx.send(DaemonCmd::UpdatePreferences {
            background_reaction,
            follow_up_seconds,
        });
    }

    pub fn current_phase(&self) -> DaemonPhase {
        match self.shared.lock() {
            Ok(guard) => guard.phase,
            Err(poisoned) => poisoned.into_inner().phase,
        }
    }

    pub fn current_error(&self) -> Option<String> {
        match self.shared.lock() {
            Ok(guard) => guard.error.clone(),
            Err(poisoned) => poisoned.into_inner().error.clone(),
        }
    }

    pub fn current_hud_snapshot(&self) -> VoiceHudSnapshot {
        match self.shared.lock() {
            Ok(guard) => guard.hud.clone(),
            Err(poisoned) => poisoned.into_inner().hud.clone(),
        }
    }

    pub fn shutdown(&self) {
        if self.shutdown_flag.swap(true, Ordering::AcqRel) {
            return;
        }
        let _ = self.playback_tx.send(PlaybackCmd::Stop);
        let _ = self.playback_tx.send(PlaybackCmd::Shutdown);
        let _ = self.cmd_tx.send(DaemonCmd::Shutdown);

        if let Ok(mut guard) = self.runtime_done_rx.lock()
            && let Some(rx) = guard.take()
        {
            let _ = rx.recv_timeout(Duration::from_millis(1_500));
        }
        if let Ok(mut guard) = self.playback_thread.lock()
            && let Some(handle) = guard.take()
        {
            let _ = handle.join();
        }
    }
}

impl Drop for VoiceDaemonHandle {
    fn drop(&mut self) {
        self.shutdown();
    }
}

struct ChunkEmitter {
    tx: mpsc::Sender<AudioChunk>,
    buf: [i16; CHUNK_SAMPLES],
    len: usize,
}

impl ChunkEmitter {
    fn new(tx: mpsc::Sender<AudioChunk>) -> Self {
        Self {
            tx,
            buf: [0; CHUNK_SAMPLES],
            len: 0,
        }
    }

    fn push(&mut self, samples: &[i16]) {
        let mut idx = 0usize;
        while idx < samples.len() {
            let needed = CHUNK_SAMPLES - self.len;
            let take = needed.min(samples.len() - idx);
            self.buf[self.len..self.len + take].copy_from_slice(&samples[idx..idx + take]);
            self.len += take;
            idx += take;
            if self.len == CHUNK_SAMPLES {
                let rms = LinearResampler::compute_rms_i16(&self.buf);
                let _ = self.tx.try_send(AudioChunk {
                    samples: self.buf,
                    rms,
                });
                self.len = 0;
            }
        }
    }
}

fn spawn_capture_thread(
    audio_tx: mpsc::Sender<AudioChunk>,
    cmd_tx: mpsc::UnboundedSender<DaemonCmd>,
    stop_flag: Arc<AtomicBool>,
    shutdown_flag: Arc<AtomicBool>,
) -> Result<std::thread::JoinHandle<()>, String> {
    std::thread::Builder::new()
        .name("orbis-voice-capture".to_string())
        .spawn(move || {
            let host = cpal::default_host();
            let Some(device) = host.default_input_device() else {
                let _ = cmd_tx.send(DaemonCmd::CaptureError(
                    "No microphone input device available.".to_string(),
                ));
                return;
            };

            let supported_config = match device.default_input_config() {
                Ok(cfg) => cfg,
                Err(err) => {
                    let _ = cmd_tx.send(DaemonCmd::CaptureError(format!(
                        "Failed to read default microphone config: {err}"
                    )));
                    return;
                }
            };

            let sample_format = supported_config.sample_format();
            let stream_config: cpal::StreamConfig = supported_config.into();
            let input_rate = stream_config.sample_rate.0;
            let channels = stream_config.channels;

            let err_tx = cmd_tx.clone();
            let err_callback = move |err: cpal::StreamError| {
                let _ = err_tx.send(DaemonCmd::CaptureError(format!(
                    "Microphone stream error: {err}"
                )));
            };

            let mut resampler = LinearResampler::new(input_rate, channels);
            let mut scratch: Vec<i16> = Vec::with_capacity(2048);
            let mut emitter = ChunkEmitter::new(audio_tx);

            let stream_result = match sample_format {
                cpal::SampleFormat::F32 => device.build_input_stream(
                    &stream_config,
                    move |data: &[f32], _| {
                        scratch.clear();
                        resampler.push_f32(data, &mut scratch);
                        emitter.push(&scratch);
                    },
                    err_callback,
                    None,
                ),
                cpal::SampleFormat::I16 => device.build_input_stream(
                    &stream_config,
                    move |data: &[i16], _| {
                        scratch.clear();
                        resampler.push_i16(data, &mut scratch);
                        emitter.push(&scratch);
                    },
                    err_callback,
                    None,
                ),
                cpal::SampleFormat::U16 => device.build_input_stream(
                    &stream_config,
                    move |data: &[u16], _| {
                        scratch.clear();
                        resampler.push_u16(data, &mut scratch);
                        emitter.push(&scratch);
                    },
                    err_callback,
                    None,
                ),
                other => {
                    let _ = cmd_tx.send(DaemonCmd::CaptureError(format!(
                        "Unsupported microphone sample format: {other:?}"
                    )));
                    return;
                }
            };

            let stream = match stream_result {
                Ok(stream) => stream,
                Err(err) => {
                    let _ = cmd_tx.send(DaemonCmd::CaptureError(format!(
                        "Failed to open microphone input stream: {err}"
                    )));
                    return;
                }
            };

            if let Err(err) = stream.play() {
                let _ = cmd_tx.send(DaemonCmd::CaptureError(format!(
                    "Failed to start microphone input stream: {err}"
                )));
                return;
            }

            while !stop_flag.load(Ordering::Acquire) && !shutdown_flag.load(Ordering::Acquire) {
                std::thread::sleep(Duration::from_millis(50));
            }
            drop(stream);
        })
        .map_err(|err| format!("Failed to spawn capture thread: {err}"))
}

struct RmsMeterSource<S> {
    inner: S,
    rms_bits: Arc<AtomicU32>,
    sum_sq: f64,
    sample_count: usize,
    window_samples: usize,
}

impl<S> RmsMeterSource<S>
where
    S: Source<Item = f32>,
{
    fn new(inner: S, rms_bits: Arc<AtomicU32>) -> Self {
        let channels = usize::from(inner.channels().max(1));
        let rate = inner.sample_rate().max(1) as usize;
        let window_samples = ((rate * channels) / 20).max(1);
        Self {
            inner,
            rms_bits,
            sum_sq: 0.0,
            sample_count: 0,
            window_samples,
        }
    }
}

impl<S> Iterator for RmsMeterSource<S>
where
    S: Source<Item = f32>,
{
    type Item = f32;

    fn next(&mut self) -> Option<Self::Item> {
        match self.inner.next() {
            Some(sample) => {
                let s = f64::from(sample);
                self.sum_sq += s * s;
                self.sample_count += 1;
                if self.sample_count >= self.window_samples {
                    let raw_rms = (self.sum_sq / self.sample_count as f64).sqrt() as f32;
                    self.rms_bits
                        .store(perceptual_rms(raw_rms).to_bits(), Ordering::Release);
                    self.sum_sq = 0.0;
                    self.sample_count = 0;
                }
                Some(sample)
            }
            None => {
                if self.sample_count > 0 {
                    let raw_rms = (self.sum_sq / self.sample_count as f64).sqrt() as f32;
                    self.rms_bits
                        .store(perceptual_rms(raw_rms).to_bits(), Ordering::Release);
                    self.sum_sq = 0.0;
                    self.sample_count = 0;
                }
                None
            }
        }
    }
}

impl<S> Source for RmsMeterSource<S>
where
    S: Source<Item = f32>,
{
    fn current_frame_len(&self) -> Option<usize> {
        self.inner.current_frame_len()
    }

    fn channels(&self) -> u16 {
        self.inner.channels()
    }

    fn sample_rate(&self) -> u32 {
        self.inner.sample_rate()
    }

    fn total_duration(&self) -> Option<Duration> {
        self.inner.total_duration()
    }
}

fn spawn_playback_thread(
    rx: std::sync::mpsc::Receiver<PlaybackCmd>,
    is_playing: Arc<AtomicBool>,
    playback_rms_bits: Arc<AtomicU32>,
    playback_ended_at: Arc<Mutex<Option<Instant>>>,
    playback_finished_notify: Arc<Notify>,
) -> Result<std::thread::JoinHandle<()>, String> {
    std::thread::Builder::new()
        .name("orbis-voice-playback".to_string())
        .spawn(move || {
            let output = OutputStream::try_default().ok();
            let mut sink = output
                .as_ref()
                .and_then(|(_, handle)| Sink::try_new(handle).ok());
            let mut playing_tts = false;

            loop {
                let cmd = match rx.recv_timeout(Duration::from_millis(25)) {
                    Ok(cmd) => Some(cmd),
                    Err(std::sync::mpsc::RecvTimeoutError::Timeout) => None,
                    Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                };

                if let Some(cmd) = cmd {
                    match cmd {
                        PlaybackCmd::PlayChime => {
                            let chime_bytes = synthesize_wake_chime_wav();
                            if let Some(active_sink) = sink.as_ref()
                                && let Ok(source) = Decoder::new(Cursor::new(chime_bytes))
                            {
                                active_sink.append(source);
                                active_sink.play();
                            }
                        }
                        PlaybackCmd::PlayAudio(bytes) => {
                            if let Some(active_sink) = sink.as_ref()
                                && let Ok(source) = Decoder::new(Cursor::new(bytes))
                            {
                                let metered = RmsMeterSource::new(
                                    source.convert_samples::<f32>(),
                                    Arc::clone(&playback_rms_bits),
                                );
                                active_sink.append(metered);
                                active_sink.play();
                                playing_tts = true;
                                is_playing.store(true, Ordering::Release);
                            }
                        }
                        PlaybackCmd::Stop => {
                            if let Some(active_sink) = sink.take() {
                                active_sink.stop();
                            }
                            sink = output
                                .as_ref()
                                .and_then(|(_, handle)| Sink::try_new(handle).ok());
                            playback_rms_bits.store(0.0f32.to_bits(), Ordering::Release);
                            if playing_tts {
                                playing_tts = false;
                                is_playing.store(false, Ordering::Release);
                                if let Ok(mut guard) = playback_ended_at.lock() {
                                    *guard = Some(Instant::now());
                                }
                                playback_finished_notify.notify_one();
                            }
                        }
                        PlaybackCmd::Shutdown => {
                            if let Some(active_sink) = sink.take() {
                                active_sink.stop();
                            }
                            playback_rms_bits.store(0.0f32.to_bits(), Ordering::Release);
                            is_playing.store(false, Ordering::Release);
                            break;
                        }
                    }
                }

                if playing_tts {
                    let is_empty = sink.as_ref().map(Sink::empty).unwrap_or(true);
                    if is_empty {
                        playing_tts = false;
                        playback_rms_bits.store(0.0f32.to_bits(), Ordering::Release);
                        is_playing.store(false, Ordering::Release);
                        if let Ok(mut guard) = playback_ended_at.lock() {
                            *guard = Some(Instant::now());
                        }
                        playback_finished_notify.notify_one();
                    }
                }
            }
        })
        .map_err(|err| format!("Failed to spawn playback thread: {err}"))
}

type WsStream =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;
type WsWriter = futures_util::stream::SplitSink<WsStream, Message>;
type WsReader = futures_util::stream::SplitStream<WsStream>;

enum ActiveCapture {
    None,
    Native {
        session: NativeSpeechSession,
        rx: mpsc::UnboundedReceiver<NativeSpeechEvent>,
        standby: bool,
    },
    Cpal {
        stop_flag: Arc<AtomicBool>,
        thread: Option<std::thread::JoinHandle<()>>,
        rx: mpsc::Receiver<AudioChunk>,
    },
    #[cfg(test)]
    External(mpsc::Receiver<AudioChunk>),
}

struct DaemonRuntime {
    config: VoiceDaemonConfig,
    state: DaemonStateMachine,
    vad: AdaptiveVad,
    ring_buffer: AudioRingBuffer,
    pending_ws_audio: Vec<i16>,
    in_utterance: bool,
    muted_until: Option<Instant>,
    last_rms: f32,
    last_hud_emit_at: Instant,
    last_standby_activity: Instant,
    playback_tx: std::sync::mpsc::Sender<PlaybackCmd>,
    is_playing: Arc<AtomicBool>,
    playback_rms_bits: Arc<AtomicU32>,
    playback_ended_at: Arc<Mutex<Option<Instant>>>,
    playback_finished_notify: Arc<Notify>,
    shared: Arc<Mutex<SharedStatus>>,
    shutdown_flag: Arc<AtomicBool>,
    cmd_tx: Option<mpsc::UnboundedSender<DaemonCmd>>,
    active_capture: ActiveCapture,
    capture_enabled: bool,
    native_failed: bool,
    native_wake_prefix_consumed: bool,
    pending_dictation: String,
    last_dictation_at: Option<Instant>,
    server_lang_is_id: bool,
    cached_screen_locked: bool,
    last_screen_lock_check: Instant,
    runtime_done_tx: Option<std::sync::mpsc::Sender<()>>,
}

impl DaemonRuntime {
    fn is_using_native_speech(&self) -> bool {
        matches!(self.active_capture, ActiveCapture::Native { .. })
    }

    fn active_dictation_target(&self) -> (&'static str, bool) {
        let configured = read_configured_voice_language(self.config.state_dir.as_deref());
        match configured.as_deref() {
            Some("id") => ("id-ID", false),
            Some("en") => ("en-US", crate::macos_speech::supports_on_device_en()),
            _ => {
                if self.server_lang_is_id {
                    ("id-ID", false)
                } else {
                    let lang_env = std::env::var("LC_ALL")
                        .or_else(|_| std::env::var("LANG"))
                        .unwrap_or_default()
                        .to_ascii_lowercase();
                    if lang_env.starts_with("id") {
                        ("id-ID", false)
                    } else {
                        ("id-ID", false)
                    }
                }
            }
        }
    }

    fn should_capture(&self) -> bool {
        !self.shutdown_flag.load(Ordering::Acquire)
            && !self.state.is_muted()
            && !matches!(self.state.phase(), DaemonPhase::Off | DaemonPhase::Error)
            && !self.cached_screen_locked
    }

    fn stop_capture(&mut self) {
        let prev = std::mem::replace(&mut self.active_capture, ActiveCapture::None);
        match prev {
            ActiveCapture::None => {}
            ActiveCapture::Native { session, .. } => {
                session.stop();
            }
            ActiveCapture::Cpal {
                stop_flag,
                mut thread,
                ..
            } => {
                stop_flag.store(true, Ordering::Release);
                if let Some(handle) = thread.take() {
                    let _ = handle.join();
                }
            }
            #[cfg(test)]
            ActiveCapture::External(rx) => {
                self.active_capture = ActiveCapture::External(rx);
            }
        }
        self.pending_dictation.clear();
        self.last_dictation_at = None;
        self.native_wake_prefix_consumed = false;
    }

    fn start_capture(&mut self) {
        if !self.capture_enabled || !matches!(self.active_capture, ActiveCapture::None) {
            return;
        }
        let native_eligible = !self.native_failed
            && crate::os_control::microphone_permission_status() == "granted"
            && crate::os_control::speech_recognition_permission_status() == "granted"
            && crate::macos_speech::supports_on_device_en();

        if native_eligible {
            let standby = self.state.phase() == DaemonPhase::Standby;
            let (locale, require_on_device) = if standby {
                ("en-US", true)
            } else {
                self.active_dictation_target()
            };
            if let Ok((session, rx)) = NativeSpeechSession::start(locale, require_on_device, true) {
                self.active_capture = ActiveCapture::Native {
                    session,
                    rx,
                    standby,
                };
                return;
            }
            self.native_failed = true;
        }

        let Some(cmd_tx) = self.cmd_tx.clone() else {
            return;
        };
        let (audio_tx, audio_rx) = mpsc::channel::<AudioChunk>(64);
        let stop_flag = Arc::new(AtomicBool::new(false));
        match spawn_capture_thread(
            audio_tx,
            cmd_tx.clone(),
            Arc::clone(&stop_flag),
            Arc::clone(&self.shutdown_flag),
        ) {
            Ok(handle) => {
                self.active_capture = ActiveCapture::Cpal {
                    stop_flag,
                    thread: Some(handle),
                    rx: audio_rx,
                };
            }
            Err(err) => {
                let _ = cmd_tx.send(DaemonCmd::CaptureError(err));
            }
        }
    }

    fn reconcile_capture(&mut self) {
        if !self.capture_enabled {
            return;
        }
        if !self.should_capture() {
            if !matches!(self.active_capture, ActiveCapture::None) {
                self.stop_capture();
            }
        } else if matches!(self.active_capture, ActiveCapture::None) {
            self.start_capture();
        }
    }

    fn switch_native_mode(&mut self, standby: bool) {
        let (locale, require_on_device) = if standby {
            ("en-US", true)
        } else {
            self.active_dictation_target()
        };
        if let ActiveCapture::Native {
            ref session,
            standby: ref mut current_standby,
            ..
        } = self.active_capture
        {
            *current_standby = standby;
            session.switch_mode(locale, require_on_device);
        }
    }

    async fn run(
        mut self,
        mut cmd_rx: mpsc::UnboundedReceiver<DaemonCmd>,
        initial_effects: Vec<StateEffect>,
    ) {
        let mut ws_writer: Option<WsWriter> = None;
        let mut ws_reader: Option<WsReader> = None;
        let mut tick_interval = tokio::time::interval(Duration::from_millis(66));
        tick_interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

        if !initial_effects.is_empty() {
            self.apply_effects(initial_effects, &mut ws_writer).await;
            if self.config.start_armed {
                self.ensure_ws_connected(&mut ws_writer, &mut ws_reader).await;
            }
        }
        self.reconcile_capture();

        enum CaptureMsg {
            Native(Option<NativeSpeechEvent>),
            Cpal(Option<AudioChunk>),
        }

        loop {
            if self.shutdown_flag.load(Ordering::Acquire) {
                break;
            }

            tokio::select! {
                cmd = cmd_rx.recv() => {
                    match cmd {
                        Some(DaemonCmd::Shutdown) | None => break,
                        Some(cmd) => {
                            if self.handle_command(cmd, &mut ws_writer, &mut ws_reader).await {
                                break;
                            }
                        }
                    }
                }
                capture_ev = async {
                    match &mut self.active_capture {
                        ActiveCapture::Native { rx, .. } => CaptureMsg::Native(rx.recv().await),
                        ActiveCapture::Cpal { rx, .. } => CaptureMsg::Cpal(rx.recv().await),
                        #[cfg(test)]
                        ActiveCapture::External(rx) => CaptureMsg::Cpal(rx.recv().await),
                        ActiveCapture::None => std::future::pending().await,
                    }
                } => {
                    match capture_ev {
                        CaptureMsg::Native(Some(ev)) => {
                            self.handle_native_event(ev, &mut ws_writer, &mut ws_reader).await;
                        }
                        CaptureMsg::Native(None) => {
                            if matches!(self.active_capture, ActiveCapture::Native { .. }) {
                                self.stop_capture();
                            }
                        }
                        CaptureMsg::Cpal(Some(chunk)) => {
                            self.handle_audio_chunk(chunk, &mut ws_writer, &mut ws_reader).await;
                        }
                        CaptureMsg::Cpal(None) => {}
                    }
                }
                ws_msg = async {
                    match ws_reader.as_mut() {
                        Some(reader) => reader.next().await,
                        None => std::future::pending().await,
                    }
                } => {
                    match ws_msg {
                        Some(Ok(msg)) => {
                            self.handle_ws_message(msg, &mut ws_writer, &mut ws_reader).await;
                        }
                        Some(Err(err)) => {
                            self.disconnect_ws(&mut ws_writer, &mut ws_reader).await;
                            let effects = self.state.set_error(Some(format!("Voice connection error: {err}")));
                            self.apply_effects(effects, &mut ws_writer).await;
                        }
                        None => {
                            self.disconnect_ws(&mut ws_writer, &mut ws_reader).await;
                        }
                    }
                }
                _ = self.playback_finished_notify.notified() => {
                    let now = Instant::now();
                    let effects = self.state.on_playback_finished(now);
                    if effects.is_empty() && self.state.phase() == DaemonPhase::Speaking {
                        self.emit_hud(now);
                    } else {
                        self.apply_effects(effects, &mut ws_writer).await;
                    }
                }
                _ = tick_interval.tick() => {
                    self.handle_tick(&mut ws_writer, &mut ws_reader).await;
                }
            }

            if should_auto_stop_on_phase(self.config.auto_stop_on_standby, self.state.phase()) {
                self.shutdown_flag.store(true, Ordering::Release);
                let _ = self.playback_tx.send(PlaybackCmd::Shutdown);
                break;
            }
        }

        self.stop_capture();
        self.disconnect_ws(&mut ws_writer, &mut ws_reader).await;
        let muted_on_exit = !self.config.auto_stop_on_standby && self.state.is_muted();
        if let Ok(mut guard) = self.shared.lock() {
            guard.phase = DaemonPhase::Off;
            guard.error = None;
            guard.hud = VoiceHudSnapshot::hidden(DaemonPhase::Off.as_str(), muted_on_exit);
        }
        (self.config.on_state_change)(DaemonPhase::Off, None);
        (self.config.on_hud_update)(VoiceHudSnapshot::hidden(
            DaemonPhase::Off.as_str(),
            muted_on_exit,
        ));
        if let Some(done_tx) = self.runtime_done_tx.take() {
            let _ = done_tx.send(());
        }
    }

    async fn handle_command(
        &mut self,
        cmd: DaemonCmd,
        ws_writer: &mut Option<WsWriter>,
        ws_reader: &mut Option<WsReader>,
    ) -> bool {
        let now = Instant::now();
        match cmd {
            DaemonCmd::ArmNow => {
                self.muted_until = None;
                self.in_utterance = false;
                self.pending_ws_audio.clear();
                self.pending_dictation.clear();
                self.last_dictation_at = None;
                self.native_wake_prefix_consumed = false;
                self.last_standby_activity = now;
                let effects = self.state.on_arm_now(now);
                self.apply_effects(effects, ws_writer).await;
                self.reconcile_capture();
                self.ensure_ws_connected(ws_writer, ws_reader).await;
            }
            DaemonCmd::StopOrBargeIn | DaemonCmd::BargeIn => {
                self.in_utterance = false;
                self.last_rms = 0.0;
                self.pending_ws_audio.clear();
                self.ring_buffer.clear();
                self.pending_dictation.clear();
                self.last_dictation_at = None;
                self.native_wake_prefix_consumed = false;
                let effects = self.state.on_barge_in(true, now);
                self.apply_effects(effects, ws_writer).await;
                self.reconcile_capture();
            }
            DaemonCmd::DismissHud => {
                self.in_utterance = false;
                self.last_rms = 0.0;
                self.pending_ws_audio.clear();
                self.ring_buffer.clear();
                self.pending_dictation.clear();
                self.last_dictation_at = None;
                self.native_wake_prefix_consumed = false;
                let effects = self.state.on_barge_in(false, now);
                self.apply_effects(effects, ws_writer).await;
            }
            DaemonCmd::ApprovalReply { decision } => {
                if let Some(request_id) = self.state.take_pending_approval_id() {
                    self.emit_hud(now);
                    self.ensure_ws_connected(ws_writer, ws_reader).await;
                    if let Some(writer) = ws_writer.as_mut() {
                        let msg = json!({
                            "type": "approval_reply",
                            "turnId": self.state.active_turn_id(),
                            "requestId": request_id,
                            "decision": decision,
                        });
                        if writer
                            .send(Message::Text(msg.to_string().into()))
                            .await
                            .is_err()
                        {
                            self.disconnect_ws(ws_writer, ws_reader).await;
                        }
                    }
                }
            }
            DaemonCmd::SetMutedUntil(until) => {
                self.muted_until = until;
                let is_muted = until.is_some_and(|u| now < u);
                if is_muted {
                    self.in_utterance = false;
                    self.last_rms = 0.0;
                    self.pending_ws_audio.clear();
                    self.ring_buffer.clear();
                    self.pending_dictation.clear();
                    self.last_dictation_at = None;
                    self.native_wake_prefix_consumed = false;
                }
                let effects = self.state.set_muted(is_muted);
                self.apply_effects(effects, ws_writer).await;
                self.reconcile_capture();
            }
            DaemonCmd::UpdatePreferences {
                background_reaction,
                follow_up_seconds,
            } => {
                self.state
                    .set_preferences(background_reaction, follow_up_seconds);
            }
            DaemonCmd::CaptureError(message) => {
                let effects = self.state.set_error(Some(message));
                self.apply_effects(effects, ws_writer).await;
                self.reconcile_capture();
            }
            DaemonCmd::Shutdown => return true,
        }
        false
    }

    async fn commit_native_text(
        &mut self,
        text: String,
        ws_writer: &mut Option<WsWriter>,
        ws_reader: &mut Option<WsReader>,
    ) {
        let trimmed = text.trim().to_string();
        if trimmed.is_empty() {
            return;
        }
        self.state.set_user_subtitle(trimmed.clone());
        let (turn_id, require_wake_word, effects) = self.state.on_utterance_committed();
        self.apply_effects(effects, ws_writer).await;
        self.ensure_ws_connected(ws_writer, ws_reader).await;
        if let Some(writer) = ws_writer.as_mut() {
            let msg = json!({
                "type": "utterance_text",
                "text": trimmed,
                "turnId": turn_id,
                "requireWakeWord": require_wake_word,
                "source": "native_speech",
            });
            if writer.send(Message::Text(msg.to_string().into())).await.is_err() {
                self.disconnect_ws(ws_writer, ws_reader).await;
            }
        }
    }

    async fn handle_native_event(
        &mut self,
        event: NativeSpeechEvent,
        ws_writer: &mut Option<WsWriter>,
        ws_reader: &mut Option<WsReader>,
    ) {
        let now = Instant::now();
        if let Some(until) = self.muted_until {
            if now < until {
                return;
            }
            self.muted_until = None;
            let effects = self.state.set_muted(false);
            self.apply_effects(effects, ws_writer).await;
        }
        if !self.should_capture() {
            return;
        }

        match event {
            NativeSpeechEvent::Rms(rms) => {
                if self.state.phase() != DaemonPhase::Speaking {
                    self.last_rms = perceptual_rms(rms);
                    if matches!(
                        self.state.phase(),
                        DaemonPhase::Armed | DaemonPhase::Capturing | DaemonPhase::FollowUp
                    ) && now.duration_since(self.last_hud_emit_at).as_millis() as u64
                        >= HUD_RMS_THROTTLE_MS
                    {
                        self.emit_hud(now);
                    }
                }
            }
            NativeSpeechEvent::Partial(ref raw_text) | NativeSpeechEvent::Final(ref raw_text) => {
                let is_final = matches!(event, NativeSpeechEvent::Final(_));
                match self.state.phase() {
                    DaemonPhase::Standby => {
                        if self.is_audio_ducked(now) {
                            return;
                        }
                        if let Some((_matched, remainder)) = contains_orbis_wake(raw_text) {
                            self.last_standby_activity = now;
                            let trimmed_rem = remainder.trim().to_string();
                            if trimmed_rem.is_empty() {
                                self.native_wake_prefix_consumed = false;
                                self.pending_dictation.clear();
                                self.last_dictation_at = None;
                                let effects = self.state.on_native_wake_matched(now);
                                self.apply_effects(effects, ws_writer).await;
                                self.ensure_ws_connected(ws_writer, ws_reader).await;
                            } else {
                                self.native_wake_prefix_consumed = !is_final;
                                let effects = self.state.on_native_wake_matched(now);
                                self.apply_effects(effects, ws_writer).await;
                                self.ensure_ws_connected(ws_writer, ws_reader).await;
                                if is_final {
                                    self.commit_native_text(trimmed_rem, ws_writer, ws_reader)
                                        .await;
                                    self.switch_native_mode(false);
                                } else {
                                    let start_effects = self.state.on_speech_started();
                                    self.apply_effects(start_effects, ws_writer).await;
                                    self.pending_dictation = trimmed_rem.clone();
                                    self.last_dictation_at = Some(now);
                                    let sub_effects = self.state.set_interim_subtitle(trimmed_rem);
                                    self.apply_effects(sub_effects, ws_writer).await;
                                }
                            }
                        }
                    }
                    DaemonPhase::Speaking => {
                        if is_voice_barge_in_transcript(raw_text) {
                            self.pending_dictation.clear();
                            self.last_dictation_at = None;
                            self.native_wake_prefix_consumed = false;
                            let effects = self.state.on_barge_in(true, now);
                            self.apply_effects(effects, ws_writer).await;
                        }
                    }
                    DaemonPhase::Armed | DaemonPhase::Capturing | DaemonPhase::FollowUp => {
                        if self.is_audio_ducked(now) {
                            return;
                        }
                        self.last_standby_activity = now;
                        let command_text = if self.native_wake_prefix_consumed {
                            if let Some((_, rem)) = contains_orbis_wake(raw_text) {
                                rem.trim().to_string()
                            } else {
                                raw_text.trim().to_string()
                            }
                        } else {
                            raw_text.trim().to_string()
                        };

                        if is_final {
                            let to_commit = if !command_text.is_empty() {
                                command_text
                            } else {
                                std::mem::take(&mut self.pending_dictation)
                            };
                            let was_wake_task = self.native_wake_prefix_consumed;
                            self.native_wake_prefix_consumed = false;
                            self.pending_dictation.clear();
                            self.last_dictation_at = None;
                            if !to_commit.is_empty() {
                                self.commit_native_text(to_commit, ws_writer, ws_reader).await;
                            }
                            if was_wake_task {
                                self.switch_native_mode(false);
                            }
                        } else if !command_text.is_empty() {
                            let start_effects = self.state.on_speech_started();
                            self.apply_effects(start_effects, ws_writer).await;
                            self.pending_dictation = command_text.clone();
                            self.last_dictation_at = Some(now);
                            let sub_effects = self.state.set_interim_subtitle(command_text);
                            self.apply_effects(sub_effects, ws_writer).await;
                        }
                    }
                    DaemonPhase::Thinking
                    | DaemonPhase::Muted
                    | DaemonPhase::Off
                    | DaemonPhase::Error => {}
                }
            }
            NativeSpeechEvent::TaskEnded => {
                if self.state.phase() == DaemonPhase::Capturing
                    && !self.pending_dictation.is_empty()
                {
                    let pending = std::mem::take(&mut self.pending_dictation);
                    self.last_dictation_at = None;
                    self.native_wake_prefix_consumed = false;
                    self.commit_native_text(pending, ws_writer, ws_reader).await;
                } else {
                    self.native_wake_prefix_consumed = false;
                    self.last_dictation_at = None;
                }
                if self.should_capture() {
                    let standby = self.state.phase() == DaemonPhase::Standby;
                    self.switch_native_mode(standby);
                }
            }
            NativeSpeechEvent::Error(err_msg) => {
                if self.state.phase() == DaemonPhase::Standby {
                    eprintln!(
                        "[orbis-voice] Native speech error in standby ({err_msg}); falling back to cpal."
                    );
                    self.native_failed = true;
                    self.stop_capture();
                    self.reconcile_capture();
                } else if self.should_capture() {
                    eprintln!("[orbis-voice] Native speech error ({err_msg}); rotating task.");
                    let standby = self.state.phase() == DaemonPhase::Standby;
                    self.switch_native_mode(standby);
                }
            }
        }
    }

    fn is_audio_ducked(&self, now: Instant) -> bool {
        if self.is_playing.load(Ordering::Acquire) {
            return true;
        }
        if let Ok(guard) = self.playback_ended_at.lock()
            && let Some(ended_at) = *guard
            && now.duration_since(ended_at).as_millis() < u128::from(PLAYBACK_DUCK_COOLDOWN_MS)
        {
            return true;
        }
        false
    }

    async fn handle_audio_chunk(
        &mut self,
        chunk: AudioChunk,
        ws_writer: &mut Option<WsWriter>,
        ws_reader: &mut Option<WsReader>,
    ) {
        let now = Instant::now();

        if let Some(until) = self.muted_until {
            if now < until {
                return;
            }
            self.muted_until = None;
            let effects = self.state.set_muted(false);
            self.apply_effects(effects, ws_writer).await;
        }

        if self.state.is_muted()
            || matches!(self.state.phase(), DaemonPhase::Off | DaemonPhase::Error)
            || self.cached_screen_locked
            || self.is_audio_ducked(now)
        {
            self.last_rms = 0.0;
            if !self.ring_buffer.is_empty() {
                self.ring_buffer.clear();
            }
            if self.in_utterance {
                self.in_utterance = false;
                self.pending_ws_audio.clear();
                self.vad.reset();
            }
            return;
        }

        self.ring_buffer.push_samples(&chunk.samples);
        self.last_rms = perceptual_rms(chunk.rms);

        let event = self.vad.process_frame(chunk.rms, CHUNK_DURATION_MS);
        match event {
            Some(VadEvent::SpeechStarted) => {
                self.last_standby_activity = now;
                self.in_utterance = true;
                self.pending_ws_audio = self.ring_buffer.drain_pre_roll(PRE_ROLL_SAMPLES);

                let effects = self.state.on_speech_started();
                self.apply_effects(effects, ws_writer).await;

                self.ensure_ws_connected(ws_writer, ws_reader).await;
                self.flush_pending_audio(ws_writer).await;
            }
            Some(VadEvent::SpeechFrame(_rms)) => {
                self.last_standby_activity = now;
                if self.in_utterance {
                    if self.pending_ws_audio.len() + chunk.samples.len() <= MAX_UTTERANCE_SAMPLES {
                        self.pending_ws_audio.extend_from_slice(&chunk.samples);
                    }
                    self.flush_pending_audio(ws_writer).await;
                }
            }
            Some(VadEvent::Commit { reason: _ }) => {
                self.last_standby_activity = now;
                if self.in_utterance {
                    if self.pending_ws_audio.len() + chunk.samples.len() <= MAX_UTTERANCE_SAMPLES {
                        self.pending_ws_audio.extend_from_slice(&chunk.samples);
                    }
                    self.in_utterance = false;
                    self.last_rms = 0.0;

                    self.ensure_ws_connected(ws_writer, ws_reader).await;
                    self.flush_pending_audio(ws_writer).await;

                    let (turn_id, require_wake_word, effects) =
                        self.state.on_utterance_committed();
                    self.apply_effects(effects, ws_writer).await;

                    if let Some(writer) = ws_writer.as_mut() {
                        let mut commit_msg = json!({
                            "type": "audio_commit",
                            "turnId": turn_id,
                            "sampleRate": TARGET_SAMPLE_RATE,
                            "mimeType": "audio/pcm",
                            "requireWakeWord": require_wake_word,
                        });
                        if require_wake_word {
                            commit_msg["localOnly"] = json!(true);
                        }
                        if writer.send(Message::Text(commit_msg.to_string().into())).await.is_err() {
                            self.disconnect_ws(ws_writer, ws_reader).await;
                        }
                    }
                }
            }
            Some(VadEvent::Discard) => {
                if self.in_utterance {
                    self.in_utterance = false;
                    self.last_rms = 0.0;
                    self.pending_ws_audio.clear();
                    let effects = self.state.on_utterance_discarded(now);
                    self.apply_effects(effects, ws_writer).await;
                    if let Some(writer) = ws_writer.as_mut() {
                        let barge_msg = json!({
                            "type": "barge_in",
                            "turnId": self.state.active_turn_id(),
                        });
                        if writer
                            .send(Message::Text(barge_msg.to_string().into()))
                            .await
                            .is_err()
                        {
                            self.disconnect_ws(ws_writer, ws_reader).await;
                        }
                    }
                }
            }
            None => {}
        }

        if matches!(
            self.state.phase(),
            DaemonPhase::Armed | DaemonPhase::Capturing | DaemonPhase::FollowUp
        ) && now.duration_since(self.last_hud_emit_at).as_millis() as u64 >= HUD_RMS_THROTTLE_MS
        {
            self.emit_hud(now);
        }
    }

    async fn flush_pending_audio(&mut self, ws_writer: &mut Option<WsWriter>) {
        if self.pending_ws_audio.is_empty() {
            return;
        }
        let Some(writer) = ws_writer.as_mut() else {
            return;
        };

        let samples = std::mem::take(&mut self.pending_ws_audio);
        for slice in samples.chunks(WS_AUDIO_FRAME_SAMPLES) {
            let bytes = pcm16_to_le_bytes(slice);
            if writer.send(Message::Binary(bytes.into())).await.is_err() {
                break;
            }
        }
    }

    async fn handle_ws_message(
        &mut self,
        msg: Message,
        ws_writer: &mut Option<WsWriter>,
        ws_reader: &mut Option<WsReader>,
    ) {
        let now = Instant::now();
        match msg {
            Message::Binary(bytes) => {
                if let Some((turn_id, payload)) = decode_turn_audio_frame(&bytes) {
                    let (accepted, effects) = self.state.on_audio_frame(turn_id);
                    if accepted && !payload.is_empty() {
                        let _ = self.playback_tx.send(PlaybackCmd::PlayAudio(payload.to_vec()));
                    }
                    self.apply_effects(effects, ws_writer).await;
                }
            }
            Message::Text(text) => {
                let Ok(value) = serde_json::from_str::<Value>(&text) else {
                    return;
                };
                let Some(event_type) = value.get("type").and_then(Value::as_str) else {
                    return;
                };
                let turn_id = value
                    .get("turnId")
                    .and_then(Value::as_u64)
                    .unwrap_or(0) as u32;

                let effects = match event_type {
                    "ready" => {
                        if value
                            .get("greeting")
                            .and_then(Value::as_str)
                            .is_some_and(|g| g.contains("siap"))
                        {
                            self.server_lang_is_id = true;
                        }
                        match value.get("sttAvailable").and_then(Value::as_bool) {
                            Some(false) if !self.is_using_native_speech() => {
                                self.state.set_error(Some(STT_UNAVAILABLE_ERROR.to_string()))
                            }
                            Some(true)
                                if self.state.error_message().as_deref()
                                    == Some(STT_UNAVAILABLE_ERROR) =>
                            {
                                self.state.set_error(None)
                            }
                            _ => Vec::new(),
                        }
                    }
                    "state" => Vec::new(),
                    "wake_miss" => self.state.on_wake_miss(turn_id),
                    "wake_ack" => {
                        self.last_standby_activity = now;
                        self.state.on_wake_ack(turn_id, now)
                    }
                    "user_transcript" => {
                        self.last_standby_activity = now;
                        let transcript = value
                            .get("text")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        self.state.on_user_transcript(turn_id, transcript)
                    }
                    "tool_pill" => {
                        let label = value
                            .get("label")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        let status = value
                            .get("status")
                            .and_then(Value::as_str)
                            .unwrap_or("running")
                            .to_string();
                        self.state.on_tool_pill(turn_id, label, status)
                    }
                    "assistant_delta" => {
                        let delta = value
                            .get("text")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        let is_final = value
                            .get("final")
                            .and_then(Value::as_bool)
                            .unwrap_or(false);
                        self.state.on_assistant_delta(turn_id, delta, is_final)
                    }
                    "approval_prompt" => {
                        self.last_standby_activity = now;
                        let request_id = value
                            .get("requestId")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        let summary = value
                            .get("summary")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        let risk = value
                            .get("risk")
                            .and_then(Value::as_str)
                            .unwrap_or("medium")
                            .to_string();
                        let playing = self.is_playing.load(Ordering::Acquire);
                        self.state
                            .on_approval_prompt(turn_id, request_id, summary, risk, playing, now)
                    }
                    "agent_thread" => {
                        let project_id = value
                            .get("projectId")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        let thread_id = value
                            .get("threadId")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        let project_title = value
                            .get("projectTitle")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        self.state
                            .on_agent_thread(turn_id, project_id, thread_id, project_title)
                    }
                    "audio_meta" => Vec::new(),
                    "follow_up_window" => {
                        let duration_ms = value
                            .get("durationMs")
                            .and_then(Value::as_u64)
                            .unwrap_or(0);
                        let playing = self.is_playing.load(Ordering::Acquire);
                        self.state
                            .on_follow_up_window(turn_id, duration_ms, playing, now)
                    }
                    "turn_done" => {
                        self.last_standby_activity = now;
                        let playing = self.is_playing.load(Ordering::Acquire);
                        self.state.on_turn_done(turn_id, playing, now)
                    }
                    "error" => {
                        let err_msg = value
                            .get("message")
                            .and_then(Value::as_str)
                            .unwrap_or("Orbis voice error")
                            .to_string();
                        if turn_id == self.state.active_turn_id() || turn_id == 0 {
                            self.state.set_error(Some(err_msg))
                        } else {
                            Vec::new()
                        }
                    }
                    _ => Vec::new(),
                };
                self.apply_effects(effects, ws_writer).await;
            }
            Message::Close(_) => {
                self.disconnect_ws(ws_writer, ws_reader).await;
            }
            Message::Ping(_) | Message::Pong(_) | Message::Frame(_) => {}
        }
    }

    async fn handle_tick(
        &mut self,
        ws_writer: &mut Option<WsWriter>,
        ws_reader: &mut Option<WsReader>,
    ) {
        let now = Instant::now();
        if now.duration_since(self.last_screen_lock_check).as_millis() as u64 >= SCREEN_LOCK_CACHE_MS {
            self.last_screen_lock_check = now;
            self.cached_screen_locked = (self.config.is_screen_locked)();
            self.reconcile_capture();
        }

        if let Some(until) = self.muted_until
            && now >= until
        {
            self.muted_until = None;
            let effects = self.state.set_muted(false);
            self.apply_effects(effects, ws_writer).await;
            self.reconcile_capture();
        }

        if !self.pending_dictation.is_empty()
            && matches!(
                self.state.phase(),
                DaemonPhase::Armed | DaemonPhase::Capturing | DaemonPhase::FollowUp
            )
            && self
                .last_dictation_at
                .is_some_and(|t| now.duration_since(t).as_millis() as u64 >= NATIVE_STABILITY_COMMIT_MS)
        {
            let to_commit = std::mem::take(&mut self.pending_dictation);
            self.last_dictation_at = None;
            let was_wake_task = self.native_wake_prefix_consumed;
            self.native_wake_prefix_consumed = false;
            self.commit_native_text(to_commit, ws_writer, ws_reader).await;
            if was_wake_task {
                self.switch_native_mode(false);
            }
        }

        let effects = self.state.tick(now);
        self.apply_effects(effects, ws_writer).await;

        if self.state.phase() == DaemonPhase::Speaking
            && now.duration_since(self.last_hud_emit_at).as_millis() as u64 >= HUD_RMS_THROTTLE_MS
        {
            self.emit_hud(now);
        }

        if ws_writer.is_some()
            && self.state.phase() == DaemonPhase::Standby
            && !self.in_utterance
            && now.duration_since(self.last_standby_activity).as_secs() >= IDLE_WS_DISCONNECT_SECS
        {
            self.disconnect_ws(ws_writer, ws_reader).await;
        }
    }

    async fn apply_effects(&mut self, effects: Vec<StateEffect>, ws_writer: &mut Option<WsWriter>) {
        if effects.is_empty() {
            return;
        }
        let mut notify_state = false;
        let mut notify_hud = false;

        for effect in effects {
            match effect {
                StateEffect::PlayChime => {
                    let _ = self.playback_tx.send(PlaybackCmd::PlayChime);
                }
                StateEffect::StopPlayback => {
                    self.last_rms = 0.0;
                    let _ = self.playback_tx.send(PlaybackCmd::Stop);
                }
                StateEffect::OpenOrb(reason) => {
                    (self.config.on_open_orb)(reason);
                }
                StateEffect::SendBargeIn(turn_id) => {
                    if let Some(writer) = ws_writer.as_mut() {
                        let msg = json!({
                            "type": "barge_in",
                            "turnId": turn_id,
                        });
                        let _ = writer.send(Message::Text(msg.to_string().into())).await;
                    }
                }
                StateEffect::SetVadSilenceCommitMs(ms) => {
                    self.vad.set_silence_commit_ms(ms);
                }
                StateEffect::ResetVad => {
                    self.vad.reset();
                }
                StateEffect::SwitchSpeechMode { standby } => {
                    if standby || !self.native_wake_prefix_consumed {
                        self.switch_native_mode(standby);
                    }
                }
                StateEffect::NotifyStateChanged => {
                    notify_state = true;
                }
                StateEffect::NotifyHudChanged => {
                    notify_hud = true;
                }
            }
        }

        if notify_state {
            let phase = self.state.phase();
            let err = self.state.error_message();
            if let Ok(mut guard) = self.shared.lock() {
                guard.phase = phase;
                guard.error = err.clone();
            }
            (self.config.on_state_change)(phase, err);
        }

        if notify_hud {
            self.emit_hud(Instant::now());
        }
    }

    fn emit_hud(&mut self, now: Instant) {
        self.last_hud_emit_at = now;
        let rms = match self.state.phase() {
            DaemonPhase::Speaking => f32::from_bits(self.playback_rms_bits.load(Ordering::Acquire)),
            DaemonPhase::Armed | DaemonPhase::Capturing | DaemonPhase::FollowUp => self.last_rms,
            _ => 0.0,
        };
        let snapshot = self.state.snapshot(rms);
        if let Ok(mut guard) = self.shared.lock() {
            guard.hud = snapshot.clone();
        }
        (self.config.on_hud_update)(snapshot);
    }

    async fn ensure_ws_connected(
        &mut self,
        ws_writer: &mut Option<WsWriter>,
        ws_reader: &mut Option<WsReader>,
    ) {
        if ws_writer.is_some() {
            return;
        }
        let Some(port) = self.config.backend.port() else {
            return;
        };
        let bearer = match self.config.backend.get_bearer_token().await {
            Ok(token) => token,
            Err(err) => {
                let effects = self
                    .state
                    .set_error(Some(format!("Voice auth unavailable: {err}")));
                self.apply_effects(effects, ws_writer).await;
                return;
            }
        };

        let url = format!("ws://127.0.0.1:{port}/ws/orbis-voice?token={bearer}");
        let mut request = match url.into_client_request() {
            Ok(req) => req,
            Err(err) => {
                let effects = self
                    .state
                    .set_error(Some(format!("Invalid voice WS URL: {err}")));
                self.apply_effects(effects, ws_writer).await;
                return;
            }
        };
        if let Ok(auth_header) = HeaderValue::from_str(&format!("Bearer {bearer}")) {
            request.headers_mut().insert("Authorization", auth_header);
        }

        match tokio_tungstenite::connect_async(request).await {
            Ok((stream, _)) => {
                let (mut writer, reader) = stream.split();
                let start_msg = json!({
                    "type": "start",
                    "mode": "auto",
                    "voiceReply": true,
                    "requireWakeWord": true,
                    "backgroundClient": true,
                });
                if writer
                    .send(Message::Text(start_msg.to_string().into()))
                    .await
                    .is_err()
                {
                    return;
                }
                *ws_writer = Some(writer);
                *ws_reader = Some(reader);
                self.last_standby_activity = Instant::now();
            }
            Err(err) => {
                let effects = self
                    .state
                    .set_error(Some(format!("Failed to connect voice WS: {err}")));
                self.apply_effects(effects, ws_writer).await;
            }
        }
    }

    async fn disconnect_ws(
        &mut self,
        ws_writer: &mut Option<WsWriter>,
        ws_reader: &mut Option<WsReader>,
    ) {
        if let Some(mut writer) = ws_writer.take() {
            let stop_msg = json!({ "type": "stop" });
            let _ = writer.send(Message::Text(stop_msg.to_string().into())).await;
            let _ = writer.close().await;
        }
        *ws_reader = None;
    }
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn audio_ring_buffer_preserves_pre_roll_across_wraparound() {
        let mut ring = AudioRingBuffer::new(10);
        ring.push_samples(&[1, 2, 3, 4, 5, 6]);
        assert_eq!(ring.len(), 6);
        assert_eq!(ring.drain_pre_roll(4), vec![3, 4, 5, 6]);

        // Push 7 more samples so the ring wraps around past capacity 10 (total 13 pushed: 4..=13 remain).
        ring.push_samples(&[7, 8, 9, 10, 11, 12, 13]);
        assert_eq!(ring.len(), 10);
        assert_eq!(ring.drain_pre_roll(6), vec![8, 9, 10, 11, 12, 13]);
        assert_eq!(ring.drain_pre_roll(20), vec![4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);

        // Push larger than capacity keeps only trailing `capacity` samples.
        ring.push_samples(&[100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111]);
        assert_eq!(ring.len(), 10);
        assert_eq!(
            ring.drain_pre_roll(10),
            vec![102, 103, 104, 105, 106, 107, 108, 109, 110, 111]
        );

        ring.clear();
        assert!(ring.is_empty());
        assert_eq!(ring.drain_pre_roll(4), Vec::<i16>::new());
    }

    #[test]
    fn linear_resampler_downsamples_48khz_stereo_to_16khz_mono() {
        let mut resampler = LinearResampler::new(48_000, 2);
        // 1 second of 48kHz stereo = 48,000 frames (96,000 interleaved f32 samples).
        let mut interleaved = Vec::with_capacity(48_000 * 2);
        for i in 0..48_000 {
            let phase = 2.0 * std::f32::consts::PI * 440.0 * (i as f32 / 48_000.0);
            let val = 0.5 * phase.sin();
            interleaved.push(val);
            interleaved.push(val);
        }

        let mut out = Vec::new();
        // Feed in chunks to verify streaming continuity across calls.
        for chunk in interleaved.chunks(960) {
            resampler.push_f32(chunk, &mut out);
        }

        assert_eq!(out.len(), 16_000);
        let rms = LinearResampler::compute_rms_i16(&out);
        // Expected RMS of 0.5 * sin(..) is 0.5 / sqrt(2) ~= 0.3535
        assert!((rms - 0.3535).abs() < 0.02, "unexpected rms: {rms}");
    }

    #[test]
    fn resampler_attenuates_14khz_aliasing_tone_at_48khz() {
        let mut resampler = LinearResampler::new(48_000, 2);
        let amplitude = 0.8_f32;
        let in_rms = amplitude / 2.0_f32.sqrt();
        let mut interleaved = Vec::with_capacity(48_000 * 2);
        for i in 0..48_000 {
            let phase = 2.0 * std::f32::consts::PI * 14_000.0 * (i as f32 / 48_000.0);
            let val = amplitude * phase.sin();
            interleaved.push(val);
            interleaved.push(val);
        }

        let mut out = Vec::new();
        for chunk in interleaved.chunks(960) {
            resampler.push_f32(chunk, &mut out);
        }

        assert_eq!(out.len(), 16_000);
        // Ignore the initial 63-tap FIR transient (~21 output samples at 16 kHz).
        let out_rms = LinearResampler::compute_rms_i16(&out[64..]);
        let ratio = out_rms / in_rms;
        assert!(
            ratio < 0.056,
            "expected >= 25 dB attenuation (ratio < 0.056), got out_rms={out_rms}, in_rms={in_rms}, ratio={ratio}"
        );
    }

    #[test]
    fn perceptual_rms_maps_and_clamps_expected_values() {
        assert_eq!(perceptual_rms(0.0), 0.0);
        assert_eq!(perceptual_rms(-0.25), 0.0);
        assert_eq!(perceptual_rms(f32::NAN), 0.0);
        assert!((perceptual_rms(0.05) - 0.5).abs() < 1e-6);
        assert_eq!(perceptual_rms(0.2), 1.0);
        assert_eq!(perceptual_rms(0.8), 1.0);
    }

    #[test]
    fn ring_buffer_clear_prevents_stale_pre_roll_leak() {
        let mut ring = AudioRingBuffer::new(RING_BUFFER_CAPACITY);
        ring.push_samples(&[1000, -1000, 2000, -2000]);
        assert!(!ring.is_empty());

        ring.clear();
        assert!(ring.is_empty());
        assert!(ring.drain_pre_roll(PRE_ROLL_SAMPLES).is_empty());

        ring.push_samples(&[42, 43]);
        assert_eq!(ring.drain_pre_roll(PRE_ROLL_SAMPLES), vec![42, 43]);
    }

    #[test]
    fn adaptive_vad_ignores_silence_detects_speech_and_commits_on_trailing_silence() {
        let mut vad = AdaptiveVad::default();

        // Background silence frames update noise floor without triggering speech.
        for _ in 0..20 {
            assert_eq!(vad.process_frame(0.004, 20), None);
        }
        assert!(!vad.is_in_speech());
        assert!(vad.noise_floor() >= NOISE_FLOOR_MIN && vad.noise_floor() <= NOISE_FLOOR_MAX);

        // Brief spike (< 120ms) does not trigger SpeechStarted.
        for _ in 0..5 {
            assert_eq!(vad.process_frame(0.05, 20), None);
        }
        assert_eq!(vad.process_frame(0.003, 20), None);
        assert!(!vad.is_in_speech());

        // Sustained speech >= 120ms (6 x 20ms frames) triggers SpeechStarted on 6th frame.
        for i in 0..6 {
            let ev = vad.process_frame(0.05, 20);
            if i < 5 {
                assert_eq!(ev, None);
            } else {
                assert_eq!(ev, Some(VadEvent::SpeechStarted));
            }
        }
        assert!(vad.is_in_speech());

        // Continue active speech to reach >= 240ms total voiced duration (6 more x 20ms = 120ms).
        for _ in 0..6 {
            assert_eq!(vad.process_frame(0.06, 20), Some(VadEvent::SpeechFrame(0.06)));
        }

        // Trailing silence for 880ms stays in utterance, commits at 900ms (45 x 20ms).
        for i in 0..45 {
            let ev = vad.process_frame(0.003, 20);
            if i < 44 {
                assert_eq!(ev, Some(VadEvent::SpeechFrame(0.003)));
            } else {
                assert_eq!(
                    ev,
                    Some(VadEvent::Commit {
                        reason: CommitReason::Silence
                    })
                );
            }
        }
        assert!(!vad.is_in_speech());
    }

    #[test]
    fn adaptive_vad_discards_short_burst_under_min_voiced_ms() {
        let mut vad = AdaptiveVad::default();

        // Trigger speech onset (120ms = 6 frames).
        for i in 0..6 {
            let ev = vad.process_frame(0.05, 20);
            if i < 5 {
                assert_eq!(ev, None);
            } else {
                assert_eq!(ev, Some(VadEvent::SpeechStarted));
            }
        }
        // Only 40ms more active speech (160ms total < MIN_VOICED_COMMIT_MS 240ms).
        assert_eq!(vad.process_frame(0.05, 20), Some(VadEvent::SpeechFrame(0.05)));
        assert_eq!(vad.process_frame(0.05, 20), Some(VadEvent::SpeechFrame(0.05)));

        // Trailing silence reaches 900ms -> emits Discard instead of Commit.
        for i in 0..45 {
            let ev = vad.process_frame(0.003, 20);
            if i < 44 {
                assert_eq!(ev, Some(VadEvent::SpeechFrame(0.003)));
            } else {
                assert_eq!(ev, Some(VadEvent::Discard));
            }
        }
        assert!(!vad.is_in_speech());
    }

    #[test]
    fn rms_meter_source_computes_perceptual_playback_rms() {
        let chime_bytes = synthesize_wake_chime_wav();
        let decoder = Decoder::new(Cursor::new(chime_bytes)).expect("valid chime wav");
        let rms_bits = Arc::new(AtomicU32::new(0.0f32.to_bits()));
        let mut metered = RmsMeterSource::new(decoder.convert_samples::<f32>(), Arc::clone(&rms_bits));

        let mut samples = 0usize;
        while metered.next().is_some() {
            samples += 1;
        }
        assert_eq!(samples, 2_880);
        let measured = f32::from_bits(rms_bits.load(Ordering::Acquire));
        assert!(
            measured > 0.1 && measured <= 1.0,
            "expected positive perceptual playback RMS, got {measured}"
        );
    }

    #[test]
    fn adaptive_vad_commits_at_max_utterance_duration() {
        let mut vad = AdaptiveVad::new(900);

        // Trigger speech onset (120ms = 6 frames).
        for _ in 0..5 {
            assert_eq!(vad.process_frame(0.08, 20), None);
        }
        assert_eq!(vad.process_frame(0.08, 20), Some(VadEvent::SpeechStarted));

        // Continuous speech up to 12,000ms (we are at 120ms, so 594 more 20ms frames -> 12,000ms).
        let mut committed_reason = None;
        for _ in 0..600 {
            if let Some(VadEvent::Commit { reason }) = vad.process_frame(0.08, 20) {
                committed_reason = Some(reason);
                break;
            }
        }
        assert_eq!(committed_reason, Some(CommitReason::MaxDuration));
        assert!(!vad.is_in_speech());
    }

    #[test]
    fn synthesize_wake_chime_wav_produces_valid_riff_wav() {
        let wav = synthesize_wake_chime_wav();
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(&wav[12..16], b"fmt ");
        assert_eq!(&wav[36..40], b"data");

        // 120ms @ 24kHz mono 16-bit = 2880 samples = 5760 bytes + 44 header = 5804 bytes.
        assert_eq!(wav.len(), 5_804);
        let riff_size = u32::from_le_bytes([wav[4], wav[5], wav[6], wav[7]]);
        let data_size = u32::from_le_bytes([wav[40], wav[41], wav[42], wav[43]]);
        assert_eq!(data_size, 5_760);
        assert_eq!(riff_size, 36 + data_size);

        // Peak amplitude stays around 15% (~4915), never clipping.
        let mut peak = 0i16;
        for chunk in wav[44..].chunks_exact(2) {
            let sample = i16::from_le_bytes([chunk[0], chunk[1]]);
            peak = peak.max(sample.saturating_abs());
        }
        assert!(peak > 3_500 && peak <= 5_200, "unexpected peak: {peak}");

        // Verify rodio can decode our generated WAV bytes cleanly.
        assert!(Decoder::new(Cursor::new(wav)).is_ok());
    }

    #[test]
    fn decode_turn_audio_frame_parses_big_endian_turn_id_and_payload() {
        assert_eq!(decode_turn_audio_frame(&[]), None);
        assert_eq!(decode_turn_audio_frame(&[1, 2, 3]), None);

        let mut frame = vec![0x00, 0x00, 0x01, 0x2A]; // turnId = 298
        frame.extend_from_slice(&[0xAA, 0xBB, 0xCC, 0xDD]);
        let decoded = decode_turn_audio_frame(&frame).expect("valid turn audio frame");
        assert_eq!(decoded.0, 298);
        assert_eq!(decoded.1, &[0xAA, 0xBB, 0xCC, 0xDD]);

        let pcm_bytes = pcm16_to_le_bytes(&[0x1234, -1]);
        assert_eq!(pcm_bytes, vec![0x34, 0x12, 0xFF, 0xFF]);
    }

    #[test]
    fn state_machine_handles_wake_miss_wake_ack_oneshot_followup_and_barge_in() {
        let t0 = Instant::now();
        let mut sm = DaemonStateMachine::new("hud-pill".to_string(), 6);
        assert_eq!(sm.phase(), DaemonPhase::Standby);
        assert!(!sm.snapshot(0.1).visible);

        // 1. Standby + wake_miss -> Standby (HUD stays hidden)
        let (turn1, req_wake1, _) = sm.on_utterance_committed();
        assert_eq!(turn1, 1);
        assert!(req_wake1);
        let miss_effects = sm.on_wake_miss(turn1);
        assert!(miss_effects.is_empty());
        assert_eq!(sm.phase(), DaemonPhase::Standby);
        assert!(!sm.snapshot(0.0).visible);

        // 2. Standby + wake_ack -> Armed (play chime, show HUD, requireWakeWord = false, 8s timeout)
        let (turn2, req_wake2, _) = sm.on_utterance_committed();
        assert!(req_wake2);
        let ack_effects = sm.on_wake_ack(turn2, t0);
        assert!(ack_effects.contains(&StateEffect::PlayChime));
        assert_eq!(sm.phase(), DaemonPhase::Armed);
        assert!(!sm.next_utterance_require_wake_word());
        assert!(sm.snapshot(0.05).visible);

        // Auto-timeout after 8s returns Armed -> Standby
        let timeout_effects = sm.tick(t0 + Duration::from_secs(8));
        assert!(timeout_effects.contains(&StateEffect::NotifyStateChanged));
        assert_eq!(sm.phase(), DaemonPhase::Standby);
        assert!(sm.next_utterance_require_wake_word());
        assert!(!sm.snapshot(0.0).visible);

        // 3. Standby + OneShot -> Thinking -> Speaking -> FollowUp -> Standby
        let (turn3, req_wake3, _) = sm.on_utterance_committed();
        assert!(req_wake3);
        assert_eq!(sm.phase(), DaemonPhase::Standby);

        sm.on_user_transcript(turn3, "what is on my calendar".to_string());
        assert_eq!(sm.phase(), DaemonPhase::Thinking);
        assert!(sm.snapshot(0.0).visible);

        sm.on_assistant_delta(turn3, "You have a meeting at 3pm.".to_string(), true);
        let (accepted, _) = sm.on_audio_frame(turn3);
        assert!(accepted);
        assert_eq!(sm.phase(), DaemonPhase::Speaking);

        // Stale turn audio frame is rejected
        let (stale_accepted, _) = sm.on_audio_frame(turn2);
        assert!(!stale_accepted);

        let t1 = t0 + Duration::from_secs(10);
        sm.on_follow_up_window(turn3, 6_000, true, t1);
        assert_eq!(sm.phase(), DaemonPhase::Speaking);
        sm.on_turn_done(turn3, true, t1);
        assert_eq!(sm.phase(), DaemonPhase::Speaking);

        // Once playback finishes, enter FollowUp for 6000ms with requireWakeWord = false
        sm.on_playback_finished(t1);
        assert_eq!(sm.phase(), DaemonPhase::FollowUp);
        assert!(!sm.next_utterance_require_wake_word());
        assert_eq!(sm.snapshot(0.0).follow_up_remaining_ms, 6_000);

        // Tick midway
        sm.tick(t1 + Duration::from_millis(2_500));
        assert_eq!(sm.phase(), DaemonPhase::FollowUp);
        assert_eq!(sm.snapshot(0.0).follow_up_remaining_ms, 3_500);

        // Tick past 6000ms -> Standby (hide HUD)
        sm.tick(t1 + Duration::from_millis(6_000));
        assert_eq!(sm.phase(), DaemonPhase::Standby);
        assert!(!sm.snapshot(0.0).visible);
        assert!(sm.next_utterance_require_wake_word());

        // 4. BargeIn / Stop -> cancels active turn (turn_id bump + stop playback) -> Standby
        sm.on_arm_now(t1);
        let (turn4, _, _) = sm.on_utterance_committed();
        sm.on_audio_frame(turn4);
        assert_eq!(sm.phase(), DaemonPhase::Speaking);

        let barge_effects = sm.on_barge_in(false, t1);
        assert!(barge_effects.contains(&StateEffect::StopPlayback));
        assert!(barge_effects.contains(&StateEffect::SendBargeIn(turn4)));
        assert!(sm.active_turn_id() > turn4);
        assert_eq!(sm.phase(), DaemonPhase::Standby);
        assert!(!sm.snapshot(0.0).visible);

        // Old turn audio frame is now rejected after barge-in
        let (after_barge_accepted, _) = sm.on_audio_frame(turn4);
        assert!(!after_barge_accepted);

        // 5. Muting, error, open-orb reaction, tool pills, and capturing transition
        let mut open_orb_sm = DaemonStateMachine::new("open-orb".to_string(), 6);
        let (t_open, _, _) = open_orb_sm.on_utterance_committed();
        let ack_open = open_orb_sm.on_wake_ack(t_open, t1);
        assert!(ack_open.contains(&StateEffect::OpenOrb("wake-word")));
        open_orb_sm.on_speech_started();
        assert_eq!(open_orb_sm.phase(), DaemonPhase::Capturing);

        open_orb_sm.on_tool_pill(t_open, "Calendar".to_string(), "running".to_string());
        open_orb_sm.on_tool_pill(t_open, "Calendar".to_string(), "done".to_string());
        assert_eq!(open_orb_sm.snapshot(0.0).tool_pills.len(), 1);
        assert_eq!(open_orb_sm.snapshot(0.0).tool_pills[0].status, "done");

        open_orb_sm.set_muted(true);
        assert!(open_orb_sm.is_muted());
        assert_eq!(open_orb_sm.phase(), DaemonPhase::Muted);
        open_orb_sm.set_muted(false);
        assert_eq!(open_orb_sm.phase(), DaemonPhase::Standby);

        open_orb_sm.set_error(Some("mic unavailable".to_string()));
        assert_eq!(open_orb_sm.phase(), DaemonPhase::Error);
        assert_eq!(open_orb_sm.error_message().as_deref(), Some("mic unavailable"));
        open_orb_sm.set_error(None);
        assert_eq!(open_orb_sm.phase(), DaemonPhase::Standby);
    }

    #[tokio::test]
    async fn handle_ws_message_ready_tracks_stt_availability() {
        let (playback_tx, _playback_rx) = std::sync::mpsc::channel();
        let initial_hud = VoiceHudSnapshot::hidden(DaemonPhase::Standby.as_str(), false);
        let shared = Arc::new(Mutex::new(SharedStatus {
            phase: DaemonPhase::Standby,
            error: None,
            hud: initial_hud,
        }));
        let mut runtime = DaemonRuntime {
            config: VoiceDaemonConfig {
                backend: BackendManager::disabled(),
                state_dir: None,
                background_reaction: "hud-pill".to_string(),
                follow_up_seconds: 6,
                start_armed: false,
                auto_stop_on_standby: false,
                on_hud_update: Arc::new(|_| {}),
                on_open_orb: Arc::new(|_| {}),
                on_state_change: Arc::new(|_, _| {}),
                is_screen_locked: Arc::new(|| false),
            },
            state: DaemonStateMachine::new("hud-pill".to_string(), 6),
            vad: AdaptiveVad::default(),
            ring_buffer: AudioRingBuffer::new(RING_BUFFER_CAPACITY),
            pending_ws_audio: Vec::new(),
            in_utterance: false,
            muted_until: None,
            last_rms: 0.0,
            last_hud_emit_at: Instant::now(),
            last_standby_activity: Instant::now(),
            playback_tx,
            is_playing: Arc::new(AtomicBool::new(false)),
            playback_rms_bits: Arc::new(AtomicU32::new(0.0f32.to_bits())),
            playback_ended_at: Arc::new(Mutex::new(None)),
            playback_finished_notify: Arc::new(Notify::new()),
            shared,
            shutdown_flag: Arc::new(AtomicBool::new(false)),
            cmd_tx: None,
            active_capture: ActiveCapture::None,
            capture_enabled: false,
            native_failed: false,
            native_wake_prefix_consumed: false,
            pending_dictation: String::new(),
            last_dictation_at: None,
            server_lang_is_id: false,
            cached_screen_locked: false,
            last_screen_lock_check: Instant::now(),
            runtime_done_tx: None,
        };

        let mut ws_writer = None;
        let mut ws_reader = None;

        runtime
            .handle_ws_message(
                Message::Text(json!({ "type": "ready", "sttAvailable": false }).to_string().into()),
                &mut ws_writer,
                &mut ws_reader,
            )
            .await;
        assert_eq!(runtime.state.phase(), DaemonPhase::Error);
        assert_eq!(
            runtime.state.error_message().as_deref(),
            Some(STT_UNAVAILABLE_ERROR)
        );

        runtime
            .handle_ws_message(
                Message::Text(json!({ "type": "ready", "sttAvailable": true }).to_string().into()),
                &mut ws_writer,
                &mut ws_reader,
            )
            .await;
        assert_eq!(runtime.state.phase(), DaemonPhase::Standby);
        assert_eq!(runtime.state.error_message(), None);
    }

    #[test]
    fn should_auto_stop_on_phase_only_triggers_for_standby_when_enabled() {
        assert!(should_auto_stop_on_phase(true, DaemonPhase::Standby));
        assert!(!should_auto_stop_on_phase(false, DaemonPhase::Standby));
        assert!(!should_auto_stop_on_phase(true, DaemonPhase::Armed));
        assert!(!should_auto_stop_on_phase(true, DaemonPhase::Capturing));
        assert!(!should_auto_stop_on_phase(true, DaemonPhase::Thinking));
        assert!(!should_auto_stop_on_phase(true, DaemonPhase::Speaking));
        assert!(!should_auto_stop_on_phase(true, DaemonPhase::FollowUp));
        assert!(!should_auto_stop_on_phase(true, DaemonPhase::Error));
        assert!(!should_auto_stop_on_phase(true, DaemonPhase::Off));
    }

    #[tokio::test]
    async fn runtime_start_armed_and_auto_stop_on_dismiss_lifecycle() {
        let now = Instant::now();
        let mut state = DaemonStateMachine::new("hud-pill".to_string(), 6);
        let initial_effects = state.on_arm_now(now);
        assert_eq!(state.phase(), DaemonPhase::Armed);
        assert!(state.snapshot(0.0).visible);
        assert!(initial_effects.contains(&StateEffect::PlayChime));
        assert!(initial_effects.contains(&StateEffect::NotifyHudChanged));
        assert!(initial_effects.contains(&StateEffect::NotifyStateChanged));

        let shared = Arc::new(Mutex::new(SharedStatus {
            phase: state.phase(),
            error: None,
            hud: state.snapshot(0.0),
        }));
        let phases = Arc::new(Mutex::new(Vec::<DaemonPhase>::new()));
        let hud_events = Arc::new(Mutex::new(Vec::<VoiceHudSnapshot>::new()));
        let phases_cb = Arc::clone(&phases);
        let hud_cb = Arc::clone(&hud_events);

        let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
        let (_audio_tx, audio_rx) = mpsc::channel(4);
        let (playback_tx, playback_rx) = std::sync::mpsc::channel();
        let shutdown_flag = Arc::new(AtomicBool::new(false));

        let runtime = DaemonRuntime {
            config: VoiceDaemonConfig {
                backend: BackendManager::disabled(),
                state_dir: None,
                background_reaction: "hud-pill".to_string(),
                follow_up_seconds: 6,
                start_armed: true,
                auto_stop_on_standby: true,
                on_hud_update: Arc::new(move |snap| {
                    hud_cb.lock().expect("lock hud_events").push(snap);
                }),
                on_open_orb: Arc::new(|_| {}),
                on_state_change: Arc::new(move |phase, _| {
                    phases_cb.lock().expect("lock phases").push(phase);
                }),
                is_screen_locked: Arc::new(|| false),
            },
            state,
            vad: AdaptiveVad::default(),
            ring_buffer: AudioRingBuffer::new(RING_BUFFER_CAPACITY),
            pending_ws_audio: Vec::new(),
            in_utterance: false,
            muted_until: None,
            last_rms: 0.0,
            last_hud_emit_at: now,
            last_standby_activity: now,
            playback_tx,
            is_playing: Arc::new(AtomicBool::new(false)),
            playback_rms_bits: Arc::new(AtomicU32::new(0.0f32.to_bits())),
            playback_ended_at: Arc::new(Mutex::new(None)),
            playback_finished_notify: Arc::new(Notify::new()),
            shared: Arc::clone(&shared),
            shutdown_flag: Arc::clone(&shutdown_flag),
            cmd_tx: Some(cmd_tx.clone()),
            active_capture: ActiveCapture::External(audio_rx),
            capture_enabled: false,
            native_failed: false,
            native_wake_prefix_consumed: false,
            pending_dictation: String::new(),
            last_dictation_at: None,
            server_lang_is_id: false,
            cached_screen_locked: false,
            last_screen_lock_check: now,
            runtime_done_tx: None,
        };

        let task = tokio::spawn(runtime.run(cmd_rx, initial_effects));
        let _ = cmd_tx.send(DaemonCmd::DismissHud);
        task.await.expect("runtime task should finish");

        assert!(shutdown_flag.load(Ordering::Acquire));
        assert_eq!(shared.lock().expect("lock shared").phase, DaemonPhase::Off);
        assert!(!shared.lock().expect("lock shared").hud.visible);

        let recorded_phases = phases.lock().expect("lock phases");
        assert_eq!(recorded_phases.first().copied(), Some(DaemonPhase::Armed));
        assert_eq!(recorded_phases.last().copied(), Some(DaemonPhase::Off));

        let recorded_hud = hud_events.lock().expect("lock hud_events");
        assert!(recorded_hud.first().is_some_and(|s| s.visible && s.phase == "armed"));
        assert!(recorded_hud.last().is_some_and(|s| !s.visible && s.phase == "off"));

        let playback_cmds: Vec<PlaybackCmd> = playback_rx.try_iter().collect();
        assert!(playback_cmds.iter().any(|c| matches!(c, PlaybackCmd::PlayChime)));
        assert!(playback_cmds.iter().any(|c| matches!(c, PlaybackCmd::Shutdown)));
    }

    #[test]
    fn state_machine_fixes_playback_finished_mid_run_user_transcript_and_approval_prompt() {
        let t0 = Instant::now();
        let mut sm = DaemonStateMachine::new("hud-pill".to_string(), 6);

        // Bug 4a: on_playback_finished when !turn_done_received must transition Speaking -> Thinking
        let (turn1, _, _) = sm.on_utterance_committed();
        sm.on_user_transcript(turn1, "run tests".to_string());
        assert!(!sm.next_utterance_require_wake_word());
        let (accepted, _) = sm.on_audio_frame(turn1);
        assert!(accepted);
        assert_eq!(sm.phase(), DaemonPhase::Speaking);

        let finished_effects = sm.on_playback_finished(t0);
        assert_eq!(sm.phase(), DaemonPhase::Thinking);
        assert!(finished_effects.contains(&StateEffect::NotifyStateChanged));
        assert!(finished_effects.contains(&StateEffect::NotifyHudChanged));

        // Bug 4b: on_user_transcript from Standby clears next_utterance_require_wake_word
        let mut sm2 = DaemonStateMachine::new("hud-pill".to_string(), 6);
        let (turn2, req2, _) = sm2.on_utterance_committed();
        assert!(req2);
        assert!(sm2.next_utterance_require_wake_word());
        sm2.on_user_transcript(turn2, "deploy app".to_string());
        assert!(!sm2.next_utterance_require_wake_word());

        // approval_prompt & agent_thread populate HUD snapshot and enter FollowUp when not speaking
        let thread_effects = sm2.on_agent_thread(
            turn2,
            "proj_1".to_string(),
            "thread_1".to_string(),
            "Orbis".to_string(),
        );
        assert!(thread_effects.contains(&StateEffect::NotifyHudChanged));
        assert_eq!(
            sm2.snapshot(0.0).active_thread,
            Some(HudActiveThread {
                project_id: "proj_1".to_string(),
                thread_id: "thread_1".to_string(),
                project_title: "Orbis".to_string(),
            })
        );

        let approval_effects = sm2.on_approval_prompt(
            turn2,
            "req_9".to_string(),
            "Run rm -rf build?".to_string(),
            "high".to_string(),
            false,
            t0,
        );
        assert!(approval_effects.contains(&StateEffect::NotifyStateChanged));
        assert_eq!(sm2.phase(), DaemonPhase::FollowUp);
        assert!(!sm2.next_utterance_require_wake_word());
        assert_eq!(
            sm2.snapshot(0.0).pending_approval,
            Some(HudApprovalPrompt {
                request_id: "req_9".to_string(),
                summary: "Run rm -rf build?".to_string(),
                risk: "high".to_string(),
            })
        );
    }

    #[tokio::test]
    async fn stop_or_barge_in_and_barge_in_commands_rearm_immediately() {
        let now = Instant::now();
        let mut state = DaemonStateMachine::new("hud-pill".to_string(), 6);
        let (turn1, _, _) = state.on_utterance_committed();
        state.on_user_transcript(turn1, "explain rust".to_string());
        state.on_audio_frame(turn1);
        assert_eq!(state.phase(), DaemonPhase::Speaking);

        let shared = Arc::new(Mutex::new(SharedStatus {
            phase: state.phase(),
            error: None,
            hud: state.snapshot(0.0),
        }));
        let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
        let (_audio_tx, audio_rx) = mpsc::channel(4);
        let (playback_tx, _playback_rx) = std::sync::mpsc::channel();
        let shutdown_flag = Arc::new(AtomicBool::new(false));

        let runtime = DaemonRuntime {
            config: VoiceDaemonConfig {
                backend: BackendManager::disabled(),
                state_dir: None,
                background_reaction: "hud-pill".to_string(),
                follow_up_seconds: 6,
                start_armed: false,
                auto_stop_on_standby: false,
                on_hud_update: Arc::new(|_| {}),
                on_open_orb: Arc::new(|_| {}),
                on_state_change: Arc::new(|_, _| {}),
                is_screen_locked: Arc::new(|| false),
            },
            state,
            vad: AdaptiveVad::default(),
            ring_buffer: AudioRingBuffer::new(RING_BUFFER_CAPACITY),
            pending_ws_audio: Vec::new(),
            in_utterance: false,
            muted_until: None,
            last_rms: 0.0,
            last_hud_emit_at: now,
            last_standby_activity: now,
            playback_tx,
            is_playing: Arc::new(AtomicBool::new(false)),
            playback_rms_bits: Arc::new(AtomicU32::new(0.0f32.to_bits())),
            playback_ended_at: Arc::new(Mutex::new(None)),
            playback_finished_notify: Arc::new(Notify::new()),
            shared: Arc::clone(&shared),
            shutdown_flag: Arc::clone(&shutdown_flag),
            cmd_tx: Some(cmd_tx.clone()),
            active_capture: ActiveCapture::External(audio_rx),
            capture_enabled: false,
            native_failed: false,
            native_wake_prefix_consumed: false,
            pending_dictation: String::new(),
            last_dictation_at: None,
            server_lang_is_id: false,
            cached_screen_locked: false,
            last_screen_lock_check: now,
            runtime_done_tx: None,
        };

        let task = tokio::spawn(runtime.run(cmd_rx, Vec::new()));
        let _ = cmd_tx.send(DaemonCmd::StopOrBargeIn);
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert_eq!(shared.lock().expect("lock shared").phase, DaemonPhase::Armed);

        let _ = cmd_tx.send(DaemonCmd::BargeIn);
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert_eq!(shared.lock().expect("lock shared").phase, DaemonPhase::Armed);

        let _ = cmd_tx.send(DaemonCmd::Shutdown);
        task.await.expect("runtime task should finish");
    }

    #[test]
    fn contains_orbis_wake_matches_fuzzy_variants_and_prefix_rules() {
        assert_eq!(
            contains_orbis_wake("Orbis"),
            Some(("Orbis".to_string(), "".to_string()))
        );
        assert_eq!(
            contains_orbis_wake("Hey Orbis, check my calendar!"),
            Some(("Hey Orbis".to_string(), "check my calendar!".to_string()))
        );
        assert_eq!(
            contains_orbis_wake("halo orvis buka catatan"),
            Some(("halo orvis".to_string(), "buka catatan".to_string()))
        );
        assert_eq!(
            contains_orbis_wake("ok orbiz"),
            Some(("ok orbiz".to_string(), "".to_string()))
        );
        assert_eq!(
            contains_orbis_wake("oke orbes, run tests"),
            Some(("oke orbes".to_string(), "run tests".to_string()))
        );
        assert_eq!(
            contains_orbis_wake("orbies"),
            Some(("orbies".to_string(), "".to_string()))
        );
        assert_eq!(
            contains_orbis_wake("arbis check mail"),
            Some(("arbis".to_string(), "check mail".to_string()))
        );

        // Prefixed-only phonetic matches
        assert_eq!(
            contains_orbis_wake("hai or base, open terminal"),
            Some(("hai or base".to_string(), "open terminal".to_string()))
        );
        assert_eq!(
            contains_orbis_wake("hey or this check status"),
            Some(("hey or this".to_string(), "check status".to_string()))
        );
        assert_eq!(
            contains_orbis_wake("hi for this!"),
            Some(("hi for this".to_string(), "".to_string()))
        );

        // Unprefixed ambiguous phrases & substrings must NOT match
        assert_eq!(contains_orbis_wake("for this reason"), None);
        assert_eq!(contains_orbis_wake("or this option"), None);
        assert_eq!(contains_orbis_wake("or base model"), None);
        assert_eq!(contains_orbis_wake("absorbed in work"), None);
        assert_eq!(contains_orbis_wake("orbiting earth"), None);
    }

    #[test]
    fn voice_barge_in_transcript_detects_stop_cues_and_multiword_speech() {
        assert!(is_voice_barge_in_transcript("stop"));
        assert!(is_voice_barge_in_transcript("Berhenti!"));
        assert!(is_voice_barge_in_transcript("tunggu"));
        assert!(is_voice_barge_in_transcript("wait"));
        assert!(is_voice_barge_in_transcript("Orbis"));
        assert!(is_voice_barge_in_transcript("cancel please"));
        assert!(is_voice_barge_in_transcript("hold on"));
        assert!(!is_voice_barge_in_transcript(""));
        assert!(!is_voice_barge_in_transcript("um"));
    }

    #[test]
    fn background_standby_errors_stay_hidden_while_armed_errors_show_hud() {
        let now = Instant::now();
        let mut sm = DaemonStateMachine::new("hud-pill".to_string(), 6);

        // Background standby error keeps HUD hidden while still reporting DaemonPhase::Error
        let standby_err_effects = sm.set_error(Some("background capture failed".to_string()));
        assert!(standby_err_effects.contains(&StateEffect::NotifyStateChanged));
        assert!(standby_err_effects.contains(&StateEffect::NotifyHudChanged));
        assert_eq!(sm.phase(), DaemonPhase::Error);
        assert_eq!(
            sm.error_message().as_deref(),
            Some("background capture failed")
        );
        let standby_snap = sm.snapshot(0.0);
        assert_eq!(standby_snap.phase, "error");
        assert!(!standby_snap.visible);
        assert_eq!(standby_snap.error_message, None);

        // User-triggered armed turn that hits an error shows the HUD error
        sm.on_arm_now(now);
        assert_eq!(sm.phase(), DaemonPhase::Armed);
        assert!(sm.snapshot(0.0).visible);

        sm.set_error(Some("microphone unavailable".to_string()));
        assert_eq!(sm.phase(), DaemonPhase::Error);
        let armed_snap = sm.snapshot(0.0);
        assert_eq!(armed_snap.phase, "error");
        assert!(armed_snap.visible);
        assert_eq!(
            armed_snap.error_message.as_deref(),
            Some("microphone unavailable")
        );

        // Dismissing returns to Standby and hides HUD + clears error
        sm.on_barge_in(false, now);
        assert_eq!(sm.phase(), DaemonPhase::Standby);
        assert!(!sm.snapshot(0.0).visible);
        assert_eq!(sm.error_message(), None);
    }
}
