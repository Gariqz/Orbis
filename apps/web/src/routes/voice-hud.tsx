import { createFileRoute } from "@tanstack/react-router";

import { OrbisVoiceHudPill } from "../components/voice/OrbisVoiceHudPill";

export const Route = createFileRoute("/voice-hud")({
  component: OrbisVoiceHudPill,
});
