# Orbis Voice Relay (Cloudflare Workers AI)

Self-hosted speech-to-text relay for **Orbis** / **Orbis Live** powered by Cloudflare Workers AI (`@cf/openai/whisper-large-v3-turbo`).

## Permanent Free Tier

Cloudflare Workers AI includes a permanent free tier with **10,000 neurons/day** (~214 minutes/day of `@cf/openai/whisper-large-v3-turbo` transcription), **zero credit card required**, and a **hard daily cap** so you are never billed for overages.

## 3-Step Deploy Guide

1. **Authenticate with Cloudflare:**

   ```bash
   cd workers/orbis-voice-relay
   npx wrangler login
   ```

2. **Deploy the Worker:**

   ```bash
   npx wrangler deploy
   ```

   _(Optional)_ Lock down your relay with a shared secret:

   ```bash
   npx wrangler secret put ORBIS_RELAY_SHARED_SECRET
   ```

3. **Connect Orbis:**

   Copy your deployed Worker URL (`https://orbis-voice-relay.<subdomain>.workers.dev`) and paste it into:
   - **Orbis Voice Settings → Advanced → Voice Relay URL**, or
   - `ORBIS_VOICE_RELAY_URL` in your server environment.

## Endpoints

- `GET /health` — returns `{ ok: true, model: "@cf/openai/whisper-large-v3-turbo", freeDailyNeurons: 10000 }`
- `POST /v1/transcribe` — accepts `audio/*` or `application/octet-stream` up to 2 MiB (optional `X-Orbis-Language` and `X-Orbis-Relay-Key` headers), returns `{ text, provider: "cloudflare-workers-ai", model: "@cf/openai/whisper-large-v3-turbo" }` with `Cache-Control: no-store`.
